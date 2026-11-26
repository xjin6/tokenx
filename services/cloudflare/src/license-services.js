const CODEX = 1, CLAUDE = 2;

export class ServicePermissionError extends Error {
  constructor(code, status, row, protocol = 2) {
    super(code);
    this.code = code;
    this.status = status;
    this.details = row ? serviceSnapshot(row, protocol) : {};
  }
}

export function serviceSnapshot(row, protocol = 2) {
  const services = { codex: !!(row.service_mask & CODEX), claude: !!(row.service_mask & CLAUDE) };
  if (protocol === 2) services.grok = row.grok_enabled === 1;
  return { serviceProtocol: protocol === 2 ? 2 : 1, servicesVersion: row.services_version, services };
}

export function hasInferenceServices(row, protocol = 2) {
  return !!row.service_mask || (protocol === 2 && row.grok_enabled === 1);
}

export function serviceMask(services) {
  if (!services || typeof services !== 'object' || Array.isArray(services) ||
      ![2,3].includes(Object.keys(services).length) ||
      Object.keys(services).some(key => !['codex','claude','grok'].includes(key)) ||
      typeof services.codex !== 'boolean' || typeof services.claude !== 'boolean' ||
      (Object.hasOwn(services,'grok') && typeof services.grok !== 'boolean')) {
    throw new ServicePermissionError('invalid_services', 400);
  }
  return (services.codex ? CODEX : 0) | (services.claude ? CLAUDE : 0);
}

export function checkGrantServices(row, protocol, purpose) {
  if (protocol === 1 || protocol === 2 || (row.service_mask & CODEX)) return;
  // Older clients can only run Codex. A renewal denial uses their existing
  // terminal revocation code so they discard the cached credential.
  if (purpose === 'renew') throw new ServicePermissionError('authorization_changed', 403);
  throw new ServicePermissionError('client_update_required', 426);
}

export function checkUsageServices(row, protocol, report) {
  if (report.service !== undefined) {
    if (![1,2].includes(protocol) || report.event !== 'status' ||
        !(protocol === 2 ? ['codex','claude','grok'] : ['codex','claude']).includes(report.service)) {
      throw new ServicePermissionError('invalid_request', 400);
    }
    const enabled = report.service === 'grok' ? row.grok_enabled === 1
      : !!(row.service_mask & (report.service === 'codex' ? CODEX : CLAUDE));
    if (!enabled) throw new ServicePermissionError('service_not_enabled', 403, row, protocol);
    return;
  }
  // A disabled service can still return unused time and learn new rights.
  if (report.event === 'stop') return;
  if (![1,2].includes(protocol)) {
    checkGrantServices(row, protocol, 'renew');
    return;
  }
  if (report.model !== undefined) throw new ServicePermissionError('invalid_request', 400);
  if (report.event !== 'status' && !hasInferenceServices(row,protocol)) throw new ServicePermissionError('service_not_enabled', 403, row, protocol);
}

export async function updateLicenseServices(env, body, now) {
  const mask = serviceMask(body.services);
  const grok = Object.hasOwn(body.services,'grok') ? Number(body.services.grok) : null;
  if (typeof body.id !== 'string' || !/^[a-f0-9-]{36}$/.test(body.id) ||
      !Number.isSafeInteger(body.expectedServicesVersion) || body.expectedServicesVersion < 0) {
    throw new ServicePermissionError('invalid_request', 400);
  }
  const results = await env.DB.batch([
    env.DB.prepare(`UPDATE licenses SET service_mask=?,grok_enabled=COALESCE(?,grok_enabled),services_version=services_version+1
      WHERE id=? AND status!='replaced' AND services_version=?
      AND (service_mask!=? OR (? IS NOT NULL AND grok_enabled!=?))`)
      .bind(mask,grok,body.id,body.expectedServicesVersion,mask,grok,grok),
    env.DB.prepare("INSERT INTO admin_events(action,license_id,created_at) SELECT 'set-services',?,? WHERE changes()=1")
      .bind(body.id,now),
  ]);
  const row = await env.DB.prepare('SELECT status,service_mask,grok_enabled,services_version FROM licenses WHERE id=?').bind(body.id).first();
  if (!row) throw new ServicePermissionError('not_found',404);
  if (row.status === 'replaced') throw new ServicePermissionError('already_replaced',409);
  if (row.service_mask !== mask || (grok !== null && row.grok_enabled !== grok)) throw new ServicePermissionError('services_changed',409,row);
  return {ok:true,id:body.id,...serviceSnapshot(row),changed:results[0].meta.changes>0};
}
