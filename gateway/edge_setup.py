from node import STATE
from enroll import save
import json, re, sys, uuid

host = sys.argv[1]
if not re.fullmatch("[A-Za-z0-9][A-Za-z0-9.-]+", host):
    sys.exit("使用独立域名")
creds = STATE / "cloud-key.json"
uid = uuid.UUID(json.loads(creds.read_text())["TunnelID"])
save(
    STATE / "edge.yml",
    f"""tunnel: {uid}
credentials-file: {creds}
protocol: http2
metrics: 127.0.0.1:19427
ingress:
  - hostname: {host}
    service: http://127.0.0.1:19426
    originRequest:
      connectTimeout: 5s
      keepAliveTimeout: 180s
  - service: http_status:404
""",
)
