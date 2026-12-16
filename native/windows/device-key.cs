using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;

// .NET Framework ships with supported Windows releases. Credentials travel only
// over stdin/stdout, never command arguments. CNG owns the non-exportable key;
// the per-user session file contains only DPAPI ciphertext.
internal static class DeviceKey
{
    private sealed class DeviceFailure : Exception
    {
        internal DeviceFailure(string code) : base(code) { }
    }

    private const string SoftwareProvider = "Microsoft Software Key Storage Provider";
    private const string HardwareProvider = "Microsoft Platform Crypto Provider";
    private static readonly UTF8Encoding Utf8 = new UTF8Encoding(false, true);
    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer
    {
        MaxJsonLength = 131072,
        RecursionLimit = 12
    };

    private static string keyName;
    private static string storeDirectory;
    private static string providerFile;
    private static string sessionFile;
    private static byte[] entropy;
    private static bool isTest;

    private static string Text(Dictionary<string, object> command, string name)
    {
        object value;
        return command.TryGetValue(name, out value) ? value as string : null;
    }

    private static bool Flag(Dictionary<string, object> command, string name)
    {
        object value;
        return command.TryGetValue(name, out value) && value is bool && (bool)value;
    }

    private static string Base64Url(byte[] bytes)
    {
        return Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');
    }

    private static void Emit(object result)
    {
        // The desktop starts this helper without a console. Changing the
        // console code page can fail on Windows even with a valid stdout pipe.
        byte[] bytes = Utf8.GetBytes(Json.Serialize(result));
        try
        {
            using (Stream output = Console.OpenStandardOutput())
            {
                output.Write(bytes, 0, bytes.Length);
                output.Flush();
            }
        }
        finally { Array.Clear(bytes, 0, bytes.Length); }
    }

    private static void EnsureStore()
    {
        // LocalAppData is deliberately outside roaming/cloud-synced preferences.
        Directory.CreateDirectory(storeDirectory);
        var permissions = new DirectorySecurity();
        permissions.SetAccessRuleProtection(true, false);
        var inheritance = InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit;
        permissions.AddAccessRule(new FileSystemAccessRule(
            WindowsIdentity.GetCurrent().User, FileSystemRights.FullControl,
            inheritance, PropagationFlags.None, AccessControlType.Allow));
        permissions.AddAccessRule(new FileSystemAccessRule(
            new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null),
            FileSystemRights.FullControl, inheritance, PropagationFlags.None, AccessControlType.Allow));
        // Do not request WRITE_DAC on every renewal if the existing protected
        // directory already has exactly the intended user and SYSTEM ACL.
        var current = Directory.GetAccessControl(storeDirectory, AccessControlSections.Access);
        if (!current.AreAccessRulesProtected ||
            current.GetSecurityDescriptorSddlForm(AccessControlSections.Access) !=
            permissions.GetSecurityDescriptorSddlForm(AccessControlSections.Access))
            Directory.SetAccessControl(storeDirectory, permissions);
    }

    // File.Exists also returns false for access errors. Treat only an actual
    // absent path as missing, particularly when deciding whether to create a key.
    private static bool StoreFileExists(string file)
    {
        try
        {
            var attributes = File.GetAttributes(file);
            if ((attributes & (FileAttributes.Directory | FileAttributes.ReparsePoint)) != 0)
                throw new DeviceFailure("device_store_denied");
            return true;
        }
        catch (FileNotFoundException) { return false; }
        catch (DirectoryNotFoundException) { return false; }
    }

    private static void AtomicWrite(string destination, byte[] bytes)
    {
        EnsureStore();
        string temporary = Path.Combine(storeDirectory, Guid.NewGuid().ToString("N") + ".tmp");
        try
        {
            using (var file = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                file.Write(bytes, 0, bytes.Length);
                file.Flush(true);
            }
            if (StoreFileExists(destination)) File.Replace(temporary, destination, null);
            else File.Move(temporary, destination);
        }
        finally
        {
            if (File.Exists(temporary)) File.Delete(temporary);
        }
    }

    private static bool MissingKey(CryptographicException error)
    {
        uint code = unchecked((uint)error.HResult);
        return code == 0x80090016 || code == 0x8009000D || code == 0x80090011;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct TpmDeviceInfo
    {
        internal uint StructVersion;
        internal uint TpmVersion;
        internal uint InterfaceType;
        internal uint ImplementationRevision;
    }

    [DllImport("tbs.dll", ExactSpelling = true)]
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    private static extern uint Tbsi_GetDeviceInfo(uint size, out TpmDeviceInfo info);

    private static bool NoCompatibleTpm()
    {
        try
        {
            TpmDeviceInfo info;
            uint result = Tbsi_GetDeviceInfo((uint)Marshal.SizeOf(typeof(TpmDeviceInfo)), out info);
            // A TPM 1.2 cannot hold this P-256 key. Other errors may be temporary
            // service/permission failures; they do not justify a new identity.
            return result == 0x8028400F || (result == 0 && info.TpmVersion == 1);
        }
        catch { return false; }
    }

    internal static bool CanUseSoftwareFallback(uint error, Func<bool> noCompatibleTpm)
    {
        // NTE_DEVICE_NOT_READY also occurs on machines without a TPM. Consult
        // TBS instead of conflating "no hardware" with a locked/busy TPM 2.0.
        switch (error)
        {
            case 0x80090013: // NTE_BAD_PROVIDER
            case 0x80090017: // NTE_PROV_TYPE_NOT_DEF
            case 0x8009001E: // NTE_PROV_DLL_NOT_FOUND
            case 0x80090029: // NTE_NOT_SUPPORTED
            case 0x80090030: // NTE_DEVICE_NOT_READY
            case 0x8028400F: // TBS_E_TPM_NOT_FOUND
                return noCompatibleTpm();
            default:
                return false;
        }
    }

    private static bool CanUseSoftwareFallback(CryptographicException error)
    {
        return CanUseSoftwareFallback(unchecked((uint)error.HResult), NoCompatibleTpm);
    }

    internal static string StoreError(uint code)
    {
        // These are temporary provider/service conditions, not permission to
        // replace a key. The Go caller retries the same operation and identity
        // under one bounded deadline. Access denial, damaged DPAPI ciphertext,
        // TPM lockout and unknown failures fail closed without an immediate retry.
        switch (code)
        {
            case 0x80090030: // NTE_DEVICE_NOT_READY (resume/startup)
            case 0x80284008: // TBS_E_SERVICE_NOT_RUNNING
            case 0x8028400B: // TBS_E_SERVICE_START_PENDING
            case 0x80280800: // TPM_E_RETRY
            case 0x80280801: // TPM_E_NEEDS_SELFTEST
            case 0x80280802: // TPM_E_DOING_SELFTEST
            case 0x80280908: // TPM_20_E_YIELDED
            case 0x8028090A: // TPM_20_E_TESTING
            case 0x80280920: // TPM_20_E_NV_RATE
            case 0x80280922: // TPM_20_E_RETRY
            case 0x80070020: // HRESULT_FROM_WIN32(ERROR_SHARING_VIOLATION)
            case 0x80070021: // HRESULT_FROM_WIN32(ERROR_LOCK_VIOLATION)
            case 0x800700AA: // HRESULT_FROM_WIN32(ERROR_BUSY)
                return "device_store_busy";
            case 0x80090022: // NTE_SILENT_CONTEXT
            case 0x8009002E: // NTE_UI_REQUIRED
            case 0x80280921: // TPM_20_E_LOCKOUT
                return "device_store_locked";
            case 0x80090010: // NTE_PERM
            case 0x80070005: // E_ACCESSDENIED
                return "device_store_denied";
            default:
                return "device_store_unavailable";
        }
    }

    private static CngKey OpenKey(string provider, bool optionalProvider)
    {
        try
        {
            return CngKey.Open(keyName, new CngProvider(provider), CngKeyOpenOptions.Silent);
        }
        catch (CryptographicException error)
        {
            if (MissingKey(error) || (optionalProvider && CanUseSoftwareFallback(error))) return null;
            throw new DeviceFailure(StoreError(unchecked((uint)error.HResult)));
        }
    }

    private static CngKey CreateKey(string provider)
    {
        var parameters = new CngKeyCreationParameters
        {
            Provider = new CngProvider(provider),
            KeyUsage = CngKeyUsages.Signing,
            ExportPolicy = CngExportPolicies.None,
            KeyCreationOptions = CngKeyCreationOptions.None,
            UIPolicy = new CngUIPolicy(CngUIProtectionLevels.None)
        };
        return CngKey.Create(CngAlgorithm.ECDsaP256, keyName, parameters);
    }

    private static CngKey GetKey(bool create)
    {
        if (StoreFileExists(providerFile))
        {
            string provider = File.ReadAllText(providerFile, Utf8);
            if (provider != SoftwareProvider && provider != HardwareProvider)
                throw new DeviceFailure("device_store_unavailable");
            // Once a provider is recorded, never silently replace an unavailable
            // hardware key with a new software identity.
            CngKey existing = OpenKey(provider, false);
            if (existing == null) throw new DeviceFailure("device_key_missing");
            return existing;
        }

        // Recover the same named key if only non-secret metadata was removed.
        CngKey key = OpenKey(SoftwareProvider, false) ?? OpenKey(HardwareProvider, true);
        if (key == null && (!create || StoreFileExists(sessionFile)))
            throw new DeviceFailure("device_key_missing");
        if (key == null)
        {
            try { key = CreateKey(HardwareProvider); }
            catch (CryptographicException error)
            {
                if (!CanUseSoftwareFallback(error)) throw new DeviceFailure(StoreError(unchecked((uint)error.HResult)));
                key = CreateKey(SoftwareProvider);
            }
        }
        try { AtomicWrite(providerFile, Utf8.GetBytes(key.Provider.Provider)); }
        catch { key.Dispose(); throw; }
        return key;
    }

    private static void Identity(bool create)
    {
        using (CngKey key = GetKey(create))
        {
            byte[] bytes = key.Export(CngKeyBlobFormat.EccPublicBlob);
            // BCRYPT_ECCKEY_BLOB: ECDSA P-256 magic, coordinate size, X, Y.
            if (bytes.Length != 72 || BitConverter.ToUInt32(bytes, 0) != 0x31534345
                || BitConverter.ToUInt32(bytes, 4) != 32)
                throw new DeviceFailure("device_store_unavailable");
            byte[] x = new byte[32], y = new byte[32];
            Buffer.BlockCopy(bytes, 8, x, 0, 32);
            Buffer.BlockCopy(bytes, 40, y, 0, 32);
            Emit(new
            {
                ok = true,
                publicKey = new { kty = "EC", crv = "P-256", x = Base64Url(x), y = Base64Url(y) },
                protection = key.Provider.Provider == HardwareProvider ? "tpm" : "windows-cng"
            });
        }
    }

    private static void Sign(string message)
    {
        if (message == null || Utf8.GetByteCount(message) > 65536)
            throw new DeviceFailure("invalid_request");
        using (CngKey key = GetKey(false))
        using (var signer = new ECDsaCng(key))
        {
            signer.HashAlgorithm = CngAlgorithm.Sha256;
            byte[] signature = signer.SignData(Utf8.GetBytes(message));
            if (signature.Length != 64) throw new DeviceFailure("device_store_unavailable");
            Emit(new { ok = true, signature = Convert.ToBase64String(signature), signatureFormat = "ieee-p1363" });
        }
    }

    private static void ReadSession()
    {
        if (!StoreFileExists(sessionFile))
        {
            Emit(new { ok = true, session = (string)null });
            return;
        }
        if (new FileInfo(sessionFile).Length > 16384)
            throw new DeviceFailure("invalid_session");
        byte[] plaintext;
        try { plaintext = ProtectedData.Unprotect(File.ReadAllBytes(sessionFile), entropy, DataProtectionScope.CurrentUser); }
        catch (CryptographicException error)
        {
            string code = StoreError(unchecked((uint)error.HResult));
            throw new DeviceFailure(code == "device_store_unavailable" ? "device_session_unreadable" : code);
        }
        try
        {
            if (plaintext.Length > 4096) throw new DeviceFailure("invalid_session");
            Emit(new { ok = true, session = Utf8.GetString(plaintext) });
        }
        finally { Array.Clear(plaintext, 0, plaintext.Length); }
    }

    private static void WriteSession(string session)
    {
        if (session == null || Utf8.GetByteCount(session) > 4096)
            throw new DeviceFailure("invalid_request");
        byte[] plaintext = Utf8.GetBytes(session);
        try
        {
            AtomicWrite(sessionFile, ProtectedData.Protect(plaintext, entropy, DataProtectionScope.CurrentUser));
        }
        finally { Array.Clear(plaintext, 0, plaintext.Length); }
        Emit(new { ok = true });
    }

    private static void CleanupTest()
    {
        if (!isTest) throw new DeviceFailure("invalid_request");
        string recordedProvider = File.Exists(providerFile) ? File.ReadAllText(providerFile, Utf8) : null;
        foreach (string provider in new[] { SoftwareProvider, HardwareProvider })
        {
            using (CngKey key = OpenKey(provider, provider == HardwareProvider && recordedProvider != HardwareProvider))
            {
                if (key != null) key.Delete();
            }
        }
        // Only the exact, validated disposable namespace can be cleaned up.
        foreach (string filename in new[] { sessionFile, providerFile })
            if (File.Exists(filename)) File.Delete(filename);
        if (Directory.Exists(storeDirectory)) Directory.Delete(storeDirectory, false);
        Emit(new { ok = true });
    }

    private static Dictionary<string, object> ReadCommand()
    {
        using (Stream input = Console.OpenStandardInput())
        using (var data = new MemoryStream())
        {
            byte[] chunk = new byte[4096];
            int count;
            while ((count = input.Read(chunk, 0, chunk.Length)) > 0)
            {
                if (data.Length + count > 131072) throw new DeviceFailure("invalid_request");
                data.Write(chunk, 0, count);
            }
            try
            {
                var command = Json.DeserializeObject(Utf8.GetString(data.ToArray())) as Dictionary<string, object>;
                if (command == null) throw new DeviceFailure("invalid_request");
                return command;
            }
            catch (ArgumentException) { throw new DeviceFailure("invalid_request"); }
            catch (InvalidOperationException) { throw new DeviceFailure("invalid_request"); }
        }
    }

    private static int Main()
    {
        try
        {
            Dictionary<string, object> command = ReadCommand();
            string action = Text(command, "action");
            string testNamespace = Text(command, "testNamespace");
            if (command.ContainsKey("testNamespace") && (testNamespace == null
                || !Regex.IsMatch(testNamespace, @"\Atest-[a-zA-Z0-9-]{1,75}\z")))
                throw new DeviceFailure("invalid_request");
            isTest = testNamespace != null;
            string ns = testNamespace ?? "v1";
            keyName = "app.tokenx.device." + ns;
            string localData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            if (String.IsNullOrEmpty(localData)) throw new DeviceFailure("device_store_unavailable");
            storeDirectory = Path.Combine(localData, "TokenX", "identity", ns);
            providerFile = Path.Combine(storeDirectory, "provider.txt");
            sessionFile = Path.Combine(storeDirectory, "license-session.bin");
            entropy = Utf8.GetBytes("app.tokenx.license." + ns);
            string mutexName = @"Local\TokenX.Device." + WindowsIdentity.GetCurrent().User.Value + "." + ns;
            using (var mutex = new Mutex(false, mutexName))
            {
                bool acquired;
                // Leave time for bounded retries under the caller's 20s budget.
                try { acquired = mutex.WaitOne(3000); }
                catch (AbandonedMutexException) { acquired = true; }
                if (!acquired) throw new DeviceFailure("device_store_busy");
                try
                {
                    switch (action)
                    {
                        case "identity": Identity(Flag(command, "create")); break;
                        case "sign": Sign(Text(command, "message")); break;
                        case "read-session": ReadSession(); break;
                        case "write-session": WriteSession(Text(command, "session")); break;
                        case "delete-session":
                            if (StoreFileExists(sessionFile)) File.Delete(sessionFile);
                            Emit(new { ok = true });
                            break;
                        case "cleanup-test": CleanupTest(); break;
                        default: throw new DeviceFailure("invalid_request");
                    }
                }
                finally { mutex.ReleaseMutex(); }
            }
            return 0;
        }
        catch (DeviceFailure error) { Emit(new { ok = false, error = error.Message }); }
        catch (UnauthorizedAccessException) { Emit(new { ok = false, error = "device_store_denied" }); }
        catch (System.Security.SecurityException) { Emit(new { ok = false, error = "device_store_denied" }); }
        catch (CryptographicException error) { Emit(new { ok = false, error = StoreError(unchecked((uint)error.HResult)) }); }
        catch (IOException error)
        {
            string code = StoreError(unchecked((uint)error.HResult));
            Emit(new { ok = false, error = code });
        }
        catch { Emit(new { ok = false, error = "device_store_unavailable" }); }
        return 1;
    }
}
