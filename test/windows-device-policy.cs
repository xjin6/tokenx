using System;

// Compiled with the production helper, with this entry point selected instead
// of DeviceKey.Main. These scenarios never query real keys or user sessions.
internal static class WindowsDevicePolicyTest
{
    private static void Check(bool result, string scenario)
    {
        if (!result) throw new Exception(scenario);
    }

    private static int Main()
    {
        try
        {
            Check(DeviceKey.CanUseSoftwareFallback(0x80090030, delegate { return true; }),
                "A confirmed absence of compatible TPM hardware must allow software CNG.");
            Check(!DeviceKey.CanUseSoftwareFallback(0x80090030, delegate { return false; }),
                "A temporarily unavailable TPM 2.0 must not be replaced by a software identity.");
            Check(!DeviceKey.CanUseSoftwareFallback(0x80090029, delegate { return false; }),
                "A provider error on an existing TPM 2.0 must not downgrade protection.");
            Check(DeviceKey.CanUseSoftwareFallback(0x80090029, delegate { return true; }),
                "TPM 1.2 without P-256 support must allow software CNG.");
            Check(DeviceKey.CanUseSoftwareFallback(0x8028400F, delegate { return true; }),
                "A no-TPM error must agree with the independent hardware probe.");
            Check(!DeviceKey.CanUseSoftwareFallback(0x8028400F, delegate { return false; }),
                "A failed or contradictory hardware probe must not cause a downgrade.");
            foreach (uint code in new uint[] { 0x8009000F, 0x80090010, 0x80090016, 0x80280007, 0x80004005 })
            {
                Check(!DeviceKey.CanUseSoftwareFallback(code, delegate
                {
                    throw new Exception("Unexpected hardware probe for an access/race/unknown error.");
                }), "Existing-key races, denied access, disabled TPM and unknown errors must fail closed.");
            }
            foreach (uint code in new uint[] { 0x80090030, 0x80284008, 0x8028400B, 0x80280800,
                0x80280801, 0x80280802, 0x80280908, 0x8028090A, 0x80280920, 0x80280922,
                0x80070020, 0x80070021, 0x800700AA })
            {
                Check(DeviceKey.StoreError(code) == "device_store_busy",
                    "Explicit temporary TPM/service/file contention must be recoverable: " + code.ToString("X"));
            }
            foreach (uint code in new uint[] { 0x80090022, 0x8009002E, 0x80280921 })
            {
                Check(DeviceKey.StoreError(code) == "device_store_locked",
                    "TPM lockout or interactive unlock requires user action.");
            }
            foreach (uint code in new uint[] { 0x80090010, 0x80070005 })
                Check(DeviceKey.StoreError(code) == "device_store_denied", "Access denial must be distinct from hardware lockout.");
            foreach (uint code in new uint[] { 0x80090005, 0x80090016, 0x80280007, 0x80284010, 0x80004005 })
                Check(DeviceKey.StoreError(code) == "device_store_unavailable", "Unclassified store failures must fail closed.");
            Console.WriteLine("PASS: no-TPM fallback, temporary TPM failures, provider errors and existing-key races.");
            return 0;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.Message);
            return 1;
        }
    }
}
