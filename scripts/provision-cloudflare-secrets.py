"""Provision generated service secrets via stdin; never reads a GitHub Token."""
from pathlib import Path
import json
import os
import secrets
import shutil
import subprocess

root = Path(__file__).resolve().parent.parent
vault = Path.home() / '.tokenx-admin'
vault.mkdir(mode=0o700, exist_ok=True)
vault.chmod(0o700)
secret_file = vault / 'cloudflare-secrets.json'
if secret_file.exists():
    values = json.loads(secret_file.read_text())
else:
    values = {name: secrets.token_urlsafe(48) for name in ('ADMIN_SECRET', 'LICENSE_SECRET', 'SESSION_SECRET')}
    descriptor = os.open(secret_file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, 'w') as stream:
        json.dump(values, stream, indent=2)
if set(values) != {'ADMIN_SECRET', 'LICENSE_SECRET', 'SESSION_SECRET'}:
    raise SystemExit('Unexpected secret file contents; not uploading.')
secret_file.chmod(0o600)
node = shutil.which('node')
if not node:
    raise SystemExit('Node.js is required.')
result = subprocess.run(
    [node, str(root / 'scripts/run-tool.js'), 'cloudflare', 'wrangler/bin/wrangler.js',
     'secret', 'bulk', '--config', str(root / 'services/cloudflare/wrangler.jsonc')],
    input=json.dumps(values), text=True, cwd=root,
)
if result.returncode:
    raise SystemExit(result.returncode)
# Keep the combined guide current without exposing credentials in the workspace.
import runpy
runpy.run_path(str(root / 'scripts/write-admin-guide.py'), run_name='__main__')
print('GitHub/Copilot Token was not read or uploaded; configure it in the Cloudflare dashboard.')
