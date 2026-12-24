"""CC Switch 3.20.1 usage query for a local gateway or shared device."""
from base64 import b64encode


# The server picks one eligible account for both quota windows. Keep
# existing cards working through accounts[] and use its summary on new ones.
SCRIPT = ('({request:{url:"{{baseUrl}}".split("/backend-api/")[0]+"/v1/mio/usage",'
          'method:"GET",headers:{Authorization:"Bearer {{apiKey}}"}},extractor:r=>r.summary})')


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
