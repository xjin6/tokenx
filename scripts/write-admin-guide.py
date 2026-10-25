"""Write one complete private Markdown guide; never print administrator secrets."""
from pathlib import Path
import json
import os

root = Path(__file__).resolve().parent.parent
vault = Path.home() / '.tokenx-admin'
vault.mkdir(mode=0o700, exist_ok=True)
vault.chmod(0o700)
secret = json.loads((vault / 'cloudflare-secrets.json').read_text())['ADMIN_SECRET']
template = (root / 'docs/guides/cloudflare-operations.md').read_text()
assert template.count('{{ADMIN_PASSWORD}}') == 1
content = template.replace('{{ADMIN_PASSWORD}}', secret)
content = content.replace('> 本文件是无口令参考模板。完整的本机管理员指南位于仓库 `docs/TokenX-Admin-Guide.md`，包含登录口令；该本机副本请勿分享或提交到 Git。', '> 本机管理员专用：本文件包含登录口令，请勿分享给普通用户。')
target = root / 'docs' / 'TokenX-Admin-Guide.md'
fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
with os.fdopen(fd, 'w') as stream:
    stream.write(content)
target.chmod(0o600)
# Keep the old pointer useful while placing the complete guide in the project folder.
legacy = vault / 'admin-login.txt'
fd = os.open(legacy, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
with os.fdopen(fd, 'w') as stream:
    stream.write('TokenX 管理入口、管理员口令和操作说明已移至：\n' + str(target) + '\n')
print('Complete private guide:', target)
