// Print the single statement to pass to Wrangler's D1 --command. This script
// performs no database/network operations. Every monetary value is derived
// from the frozen audit rows and the immutable November campaign method.
export const operations = {
  preview: `SELECT SUM(CASE WHEN reason='eligible' AND delta_microcredits>0 THEN 1 ELSE 0 END) AS account_days,
    COUNT(DISTINCT CASE WHEN delta_microcredits>0 THEN license_id END) AS accounts,
    SUM(CASE WHEN delta_microcredits>0 THEN unpriced ELSE 0 END) AS estimated_requests,
    COALESCE(SUM(delta_microcredits),0) AS adjustment_microcredits,
    ROUND(COALESCE(SUM(delta_microcredits),0)/1000000.0,2) AS adjustment_credits,
    SUM(CASE WHEN reason='insufficient_counters' THEN 1 ELSE 0 END) AS insufficient_days,
    SUM(CASE WHEN reason='insufficient_counters' THEN unpriced ELSE 0 END) AS insufficient_requests
    FROM historical_credit_candidates`,

  freeze: `UPDATE historical_credit_campaign SET state='frozen',frozen_at=unixepoch()
    WHERE id=1 AND state='collecting'`,

  apply: `UPDATE historical_credit_campaign SET state='applied',applied_at=unixepoch()
    WHERE id=1 AND state='frozen'`,

  reverse: `UPDATE historical_credit_campaign SET state='reversed',reversed_at=unixepoch()
    WHERE id=1 AND state='applied'`,

  status: `SELECT c.state,c.from_bjt_date,c.legacy_catalog,c.reference_model,
    datetime(c.opened_at,'unixepoch','+8 hours') AS snapshot_started_bjt,
    datetime(c.frozen_at,'unixepoch','+8 hours') AS frozen_bjt,
    datetime(c.applied_at,'unixepoch','+8 hours') AS applied_bjt,
    datetime(c.reversed_at,'unixepoch','+8 hours') AS reversed_bjt,
    COUNT(a.usage_date) AS account_days,COUNT(DISTINCT a.license_id) AS accounts,
    COALESCE(SUM(a.estimated_requests),0) AS estimated_requests,
    COALESCE(SUM(a.delta_microcredits),0) AS adjustment_microcredits,
    ROUND(COALESCE(SUM(a.delta_microcredits),0)/1000000.0,2) AS adjustment_credits
    FROM historical_credit_campaign c LEFT JOIN historical_credit_adjustments a ON c.id=1
    WHERE c.id=1 GROUP BY c.id`,

  accounts: `SELECT l.note AS account,COUNT(*) AS days,MIN(a.usage_date) AS first_day,
    MAX(a.usage_date) AS last_day,SUM(a.estimated_requests) AS estimated_requests,
    SUM(a.delta_microcredits) AS adjustment_microcredits,
    ROUND(SUM(a.delta_microcredits)/1000000.0,2) AS adjustment_credits
    FROM historical_credit_adjustments a JOIN licenses l ON l.id=a.license_id
    GROUP BY a.license_id ORDER BY SUM(a.delta_microcredits) DESC`,

  verify: `WITH per_account AS (
      SELECT license_id,SUM(delta_microcredits) AS amount,SUM(estimated_requests) AS requests
      FROM historical_credit_adjustments GROUP BY license_id
    ) SELECT c.state,
    (SELECT COUNT(*) FROM historical_credit_adjustments a LEFT JOIN license_credit_days d
       ON d.license_id=a.license_id AND d.usage_date=a.usage_date WHERE d.license_id IS NULL) AS missing_days,
    (SELECT COUNT(*) FROM per_account a LEFT JOIN license_credit_totals t ON t.license_id=a.license_id
       WHERE t.license_id IS NULL) AS missing_accounts,
    (SELECT COUNT(*) FROM license_credit_days d LEFT JOIN historical_credit_adjustments a
       ON d.license_id=a.license_id AND d.usage_date=a.usage_date
       WHERE d.historical_microcredits != CASE c.state WHEN 'applied' THEN COALESCE(a.delta_microcredits,0) ELSE 0 END
          OR d.historical_estimated_requests != CASE c.state WHEN 'applied' THEN COALESCE(a.estimated_requests,0) ELSE 0 END) AS mismatched_days,
    (SELECT COUNT(*) FROM license_credit_totals t LEFT JOIN per_account a ON t.license_id=a.license_id
       WHERE t.historical_microcredits != CASE c.state WHEN 'applied' THEN COALESCE(a.amount,0) ELSE 0 END
          OR t.historical_estimated_requests != CASE c.state WHEN 'applied' THEN COALESCE(a.requests,0) ELSE 0 END) AS mismatched_accounts
    FROM historical_credit_campaign c WHERE c.id=1`,
};

if (import.meta.main) {
  const operation = process.argv[2] || 'preview';
  if (!Object.hasOwn(operations, operation)) {
    console.error(`Choose one of ${Object.keys(operations).join(', ')}`);
    process.exitCode = 1;
  } else {
    console.log(operations[operation]);
  }
}
