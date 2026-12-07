import Foundation
import Security

// JSON over stdin/stdout keeps session credentials out of command arguments.
struct DeviceFailure: Error { let code: String }
let input = FileHandle.standardInput.readDataToEndOfFile()
func failure(_ code: String) throws -> Never { throw DeviceFailure(code: code) }
func base64url(_ data: Data) -> String { data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "") }
func emit(_ result: [String: Any]) { if let data = try? JSONSerialization.data(withJSONObject: result) { FileHandle.standardOutput.write(data) } }
func storeError(_ status: OSStatus) -> String {
    // securityd can be briefly unavailable during login/resume. Do not retry
    // an actually locked Keychain, denied authorization or invalid data.
    return status == errSecNotAvailable ? "device_store_busy" : "device_store_locked"
}
func securityStatus(_ error: Unmanaged<CFError>?) -> OSStatus {
    guard let error = error?.takeRetainedValue(), CFErrorGetDomain(error) as String == NSOSStatusErrorDomain else { return errSecInternalComponent }
    return OSStatus(CFErrorGetCode(error))
}

do {
    guard input.count <= 131072,
          let command = try JSONSerialization.jsonObject(with: input) as? [String: Any],
          let action = command["action"] as? String else { try failure("invalid_request") }
    // A separate namespace is available only for disposable native tests.
    let testNamespace = command["testNamespace"] as? String
    if command["testNamespace"] != nil {
        guard let value = testNamespace, value.range(of: "\\Atest-[a-zA-Z0-9-]{1,75}\\z", options: .regularExpression) != nil else { try failure("invalid_request") }
    }
    let namespace = testNamespace ?? "v1"
    let tag = Data("app.tokenx.device.\(namespace)".utf8)
    let service = "app.tokenx.license.\(namespace)"
    let keyQuery: [String: Any] = [kSecClass as String: kSecClassKey, kSecAttrApplicationTag as String: tag,
        kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom, kSecAttrKeyClass as String: kSecAttrKeyClassPrivate,
        kSecReturnRef as String: true]
    func deviceKey(create: Bool) throws -> SecKey {
        var found: CFTypeRef?
        let status = SecItemCopyMatching(keyQuery as CFDictionary, &found)
        if status == errSecSuccess, let key = found { return (key as! SecKey) }
        guard status == errSecItemNotFound else { try failure(storeError(status)) }
        guard create else { try failure("device_key_missing") }
        var error: Unmanaged<CFError>?
        guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly, [.privateKeyUsage], &error) else { try failure("device_store_unavailable") }
        let privateAttrs: [String: Any] = [kSecAttrIsPermanent as String: true, kSecAttrApplicationTag as String: tag,
            kSecAttrAccessControl as String: access]
        let attrs: [String: Any] = [kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
            kSecAttrKeySizeInBits as String: 256, kSecAttrTokenID as String: kSecAttrTokenIDSecureEnclave,
            kSecPrivateKeyAttrs as String: privateAttrs]
        if let key = SecKeyCreateRandomKey(attrs as CFDictionary, &error) { return key }
        let creationStatus = securityStatus(error)
        error = nil
        if creationStatus == errSecDuplicateItem {
            // Another process may have created the same permanent key after
            // our lookup. Recover that key; never replace the device identity.
            return try deviceKey(create: false)
        }
        // Older Intel Macs and virtual Macs may lack Secure Enclave. Keep the
        // existing first-activation fallback in Keychain; never export it to a
        // file. Existing identities are always returned above, and signing
        // uses create:false, so a busy/locked key cannot reach this fallback.
        let fallback: [String: Any] = [kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
            kSecAttrKeySizeInBits as String: 256,
            kSecPrivateKeyAttrs as String: [kSecAttrIsPermanent as String: true,
                kSecAttrApplicationTag as String: tag, kSecAttrIsExtractable as String: false,
                kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]]
        guard let key = SecKeyCreateRandomKey(fallback as CFDictionary, &error) else { try failure("device_store_unavailable") }
        return key
    }
    let sessionQuery: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: "license-session"]
    switch action {
    case "identity":
        let key = try deviceKey(create: command["create"] as? Bool == true)
        guard let pub = SecKeyCopyPublicKey(key), let bytes = SecKeyCopyExternalRepresentation(pub, nil) as Data?, bytes.count == 65 else { try failure("device_store_unavailable") }
        let attrs = SecKeyCopyAttributes(key) as? [String: Any]
        let hardware = (attrs?[kSecAttrTokenID as String] as? String) == (kSecAttrTokenIDSecureEnclave as String)
        emit(["ok": true, "publicKey": ["kty": "EC", "crv": "P-256", "x": base64url(bytes.subdata(in: 1..<33)), "y": base64url(bytes.subdata(in: 33..<65))], "protection": hardware ? "secure-enclave" : "keychain"])
    case "sign":
        guard let message = command["message"] as? String, message.utf8.count <= 65536 else { try failure("invalid_request") }
        let key = try deviceKey(create: false)
        var error: Unmanaged<CFError>?
        guard let signature = SecKeyCreateSignature(key, .ecdsaSignatureMessageX962SHA256, Data(message.utf8) as CFData, &error) as Data? else { try failure(storeError(securityStatus(error))) }
        emit(["ok": true, "signature": signature.base64EncodedString()])
    case "read-session":
        var query = sessionQuery; query[kSecReturnData as String] = true
        var result: CFTypeRef?; let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { emit(["ok": true, "session": NSNull()]) }
        else if status == errSecSuccess, let data = result as? Data, let value = String(data: data, encoding: .utf8) { emit(["ok": true, "session": value]) }
        else { try failure(storeError(status)) }
    case "write-session":
        guard let value = command["session"] as? String, value.utf8.count <= 4096 else { try failure("invalid_request") }
        let changes = [kSecValueData as String: Data(value.utf8)]
        var status = SecItemUpdate(sessionQuery as CFDictionary, changes as CFDictionary)
        if status == errSecItemNotFound {
            var query = sessionQuery; query[kSecValueData as String] = Data(value.utf8)
            query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            status = SecItemAdd(query as CFDictionary, nil)
            if status == errSecDuplicateItem { status = SecItemUpdate(sessionQuery as CFDictionary, changes as CFDictionary) }
        }
        guard status == errSecSuccess else { try failure(storeError(status)) }; emit(["ok": true])
    case "delete-session":
        let status = SecItemDelete(sessionQuery as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { try failure(storeError(status)) }; emit(["ok": true])
    case "cleanup-test":
        guard testNamespace != nil else { try failure("invalid_request") }
        SecItemDelete(sessionQuery as CFDictionary)
        var query = keyQuery; query.removeValue(forKey: kSecReturnRef as String)
        SecItemDelete(query as CFDictionary); emit(["ok": true])
    default: try failure("invalid_request")
    }
} catch let error as DeviceFailure { emit(["ok": false, "error": error.code]); exit(1) }
catch { emit(["ok": false, "error": "device_store_unavailable"]); exit(1) }
