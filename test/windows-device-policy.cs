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
