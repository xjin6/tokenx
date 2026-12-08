# Source credit recovery — December 8, 2026

GitHub's public Usage page reported that usage information was temporarily
unavailable. During the same outage, `copilot_internal/user` returned a valid-
looking `0 / Unlimited` snapshot for the Microsoft Open Source source while
retaining the existing `2027-01-01` reset date. The previous production
reconciler treated that snapshot as a real counter decrease and subtracted the
entire 674,600-credit allocation from every license and day.

The model/token ledger was not lost. `license_credit_totals`,
`license_credit_days`, request counts and token fields remained intact. When
GitHub recovered, only two new pending weight rows existed, so the old algorithm
assigned the restored source counter almost entirely to those two licenses.

The production guard now rejects unlimited snapshots and refuses a cumulative
counter decrease within the same billing cycle. A lower value can only start a
new allocation when the reset date changes. The Admin usage refresh also reloads
the license list after source reconciliation.

Before recovery, a complete 4,983,752-byte production D1 export was saved outside
OneDrive with SHA-256
`71091046dc15cf8e3c73a44486c687548ae004911c9cba8a941e4cad0f3ae451`.
The recovery was first executed against that export. Production was then rebuilt
from every source-A license/day in the current cycle using raw priced credits and
unpriced request weights. At recovery time:

- source counter: 678,926 credits;
- allocated license total: 678,926 credits across 19 licenses;
- allocated daily total: 678,926 credits across 120 rows;
- minimum daily allocation: non-negative;
- remaining pre-recovery pending rows: zero.

The final Worker version is `ca892efb-c490-4344-806a-6e22af609b41`, deployed at
100% traffic. It preserves all 11 bindings, the existing Asset collection,
Record, limited-admin enforcement, source accounting, Support, Antigravity and
the current Admin resources. Health, Admin HTML/JS, the TokenX SVG and Support
all returned HTTP 200 after deployment. Three isolated reconciliation tests and
38 focused Admin tests passed.

An earlier candidate omitted the ASSETS binding. Probes found the missing Support
and static routes immediately; that candidate was rolled back before database
recovery. No activation, message, Record, quota or conversation data changed as
part of that candidate.
