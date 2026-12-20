"""CC Switch 3.20.1 usage query for a local gateway or shared device."""
from base64 import b64encode


# The inline footer displays only the first result. Keep both windows from
# the same eligible account, without adding percentages across accounts.
SCRIPT = r'''({
  request: {
    url: "{{baseUrl}}".replace(/\/(fast\/)?(v1|backend-api\/codex)\/?$/, "") + "/v1/mio/usage",
    method: "GET",
    headers: {Authorization: "Bearer {{apiKey}}"}
  },
  extractor: function (response) {
    const rows = response.accounts.filter(a => a.active && (a.weekly != null || a.primary != null));
    if (!rows.length) return {isValid:false, invalidMessage:"额度暂不可用", extra:"额度暂不可用"};
    const score = a => a.primary === 0 ? 0 : (a.weekly ?? a.primary);
    const best = rows.reduce((a, b) => score(b) > score(a) ? b : a);
    const weekly = best.weekly != null && best.primary !== 0;
    const other = weekly ? best.primary : best.weekly;
    const label = weekly ? "周额度" : "短时额度";
    return {
      planName: "Mio · " + label, remaining: score(best), total: 100, unit: "%",
      extra: (rows.length > 1 ? "优选" : "") + label +
        (other == null ? "" : (weekly ? " · 短时 " : " · 周 ") + Math.round(other) + "%")
    };
  }
})'''


def usage_query():
    return {
        "usageEnabled": "true",
        "usageScript": b64encode(SCRIPT.encode()).decode("ascii"),
        "usageAutoInterval": "5",
    }


def usage_metadata():
    return {"usage_script": {
        "enabled": True,
        "language": "javascript",
        "code": SCRIPT,
        "timeout": 10,
        "autoQueryInterval": 5,
    }}
