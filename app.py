from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
from threading import Lock
from time import monotonic
from urllib.parse import urljoin
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfoNotFoundError

from flask import Flask, jsonify, render_template

from weather import get_weather


app = Flask(__name__)

ROOT = Path(__file__).resolve().parent
CONFIG_PATH = Path(os.environ.get("MBNET_CONFIG", ROOT / "config.json"))
if CONFIG_PATH.exists() or "MBNET_CONFIG" in os.environ:
    CONFIG = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
else:
    CONFIG = {}

DATA_FILE = Path(CONFIG.get("status_file", "/run/mbnet-dashboard/status.json"))
RADIO_FEED_URL = CONFIG.get("radio_feed_url", "").rstrip("/")
WEATHER_URL = CONFIG.get("weather_url", "")
WEATHER_TIMEZONE = CONFIG.get("weather_timezone", "America/Chicago")
WEATHER_STATION = CONFIG.get("weather_station", "Local weather station")
WEATHER_TIMESTAMP_FORMAT = CONFIG.get("weather_timestamp_format", "%d/%m/%y %H:%M:%S")
WEATHER_LABELS = CONFIG.get("weather_labels", {})
DEMO = os.environ.get("MBNET_DEMO") == "1"

if DEMO:
    DEMO_DATA = json.loads((ROOT / "examples" / "demo.json").read_text(encoding="utf-8"))
    WEATHER_STATION = "Example weather station"
    WEATHER_TIMEZONE = "UTC"


def now_utc():
    return datetime.now(timezone.utc)


def unavailable(message):
    return jsonify({"status": "error", "message": message}), 503


@app.route("/")
def index():
    links = CONFIG.get("links", {})
    navigation = CONFIG.get("navigation", [])
    if DEMO:
        links = {
            "weather": "#current-conditions",
            "aircraft": "#aircraft-tracking",
            "scanner": "#radio-scanner",
        }
        navigation = [
            {"label": "System Overview", "url": "#system-overview"},
            {"label": "Weather Station", "url": links["weather"]},
            {"label": "Aircraft Radar", "url": links["aircraft"]},
            {"label": "Radio Scanner", "url": links["scanner"]},
        ]
    return render_template(
        "index.html",
        demo=DEMO,
        links=links,
        navigation=navigation,
        radio_feed_url="" if DEMO else RADIO_FEED_URL,
        weather_station=WEATHER_STATION,
        weather_timezone=WEATHER_TIMEZONE,
    )


@app.route("/api/status")
def status():
    if DEMO:
        return jsonify(DEMO_DATA["system"] | {"timestamp": now_utc().isoformat()})

    try:
        data = json.loads(DATA_FILE.read_text(encoding="utf-8"))
        return jsonify(data)
    except FileNotFoundError:
        return jsonify({
            "status": "waiting",
            "message": "Monitoring data not available yet"
        }), 503
    except (OSError, ValueError):
        return jsonify({
            "status": "error",
            "message": "Unable to read monitoring data"
        }), 503


@app.route("/health")
def health():
    return jsonify({
        "status": "ok",
        "service": "MBNet Homelab Dashboard",
        "timestamp": now_utc().isoformat()
    })


def _fetch_json_uncached(path):
    request = Request(
        RADIO_FEED_URL + path,
        headers={"User-Agent": "MBNet-Dashboard/1.0"}
    )
    with urlopen(request, timeout=5) as response:
        data = response.read(8 * 1024 * 1024 + 1)
        if len(data) > 8 * 1024 * 1024:
            raise ValueError("Feed exceeds size limit")
        return json.loads(data)


@app.route("/api/aircraft")
def aircraft():
    if DEMO:
        return jsonify(DEMO_DATA["aircraft"] | {"timestamp": now_utc().timestamp()})
    if not RADIO_FEED_URL:
        return unavailable("Aircraft feed is not configured")

    try:
        data = fetch_json("/aircraft.json")
        planes = data["aircraft"]

        return jsonify({
            "status": "ok",
            "timestamp": data.get("now"),
            "count": len(planes),
            "positioned": sum(
                1 for p in planes
                if p.get("lat") is not None
                and p.get("lon") is not None
            ),
            "aircraft": [
                {
                    "hex": p.get("hex"),
                    "flight": p.get("flight"),
                    "altitude": p.get("alt_baro"),
                    "speed": p.get("gs"),
                    "heading": p.get("track")
                }
                for p in planes[:50]
            ]
        })

    except (OSError, ValueError, KeyError, TypeError):
        return jsonify({
            "status": "error",
            "message": "Aircraft feed unavailable"
        }), 503


@app.route("/api/scanner")
def scanner():
    if DEMO:
        return jsonify({"status": "ok", "calls": []})
    if not RADIO_FEED_URL:
        return unavailable("Scanner feed is not configured")

    try:
        calls = fetch_json("/calls/calls.json")
        recent = []

        calls = sorted(
            calls,
            key=lambda c: c.get("start_time_ms") or 0,
            reverse=True
        )

        for c in calls:
            if c.get("encrypted") != 0:
                continue

            path = c.get("audio_url") or ""

            if not re.fullmatch(
                r"/calls/[A-Za-z0-9_.-]+\.wav", path
            ):
                continue

            recent.append({
                "talkgroup": c.get("talkgroup"),
                "name": c.get("talkgroup_tag"),
                "description": c.get(
                    "talkgroup_description"
                ),
                "system": c.get("short_name"),
                "timestamp": c.get("start_time"),
                "duration_ms": c.get("call_length_ms"),
                "audio_url": urljoin(RADIO_FEED_URL + "/", path)
            })

            if len(recent) >= 10:
                break

        return jsonify({
            "status": "ok",
            "calls": recent
        })

    except (OSError, ValueError, KeyError, TypeError):
        return jsonify({
            "status": "error",
            "message": "Scanner feed unavailable"
        }), 503


CACHE_TTL = 30
FEED_CACHE = {}

FEED_LOCKS = {
    "/aircraft.json": Lock(),
    "/calls/calls.json": Lock()
}

def fetch_json(path):
    with FEED_LOCKS[path]:
        now = monotonic()
        cached = FEED_CACHE.get(path)

        if cached and now - cached[0] < CACHE_TTL:
            return cached[1]

        data = _fetch_json_uncached(path)
        FEED_CACHE[path] = (monotonic(), data)
        return data


@app.route("/api/weather")
def weather():
    if DEMO:
        return jsonify(DEMO_DATA["weather"] | {
            "station": WEATHER_STATION,
            "timestamp": now_utc().isoformat(),
            "age_seconds": 0,
            "fresh": True,
        })
    if not WEATHER_URL:
        return unavailable("Weather feed is not configured")

    try:
        return jsonify(get_weather(
            WEATHER_URL,
            WEATHER_STATION,
            WEATHER_TIMEZONE,
            WEATHER_TIMESTAMP_FORMAT,
            WEATHER_LABELS,
        ))
    except (OSError, ValueError, ZoneInfoNotFoundError):
        return unavailable("Weather observations unavailable")
