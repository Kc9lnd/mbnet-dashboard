from html.parser import HTMLParser
from urllib.request import urlopen
from datetime import datetime
from zoneinfo import ZoneInfo
from threading import Lock
from time import monotonic

CACHE_TTL = 60
STALE_SECONDS = 900

FIELDS = {
    "temperature": "Acurite Temperature WX Station",
    "humidity": "Acurite WX Station Humidity",
    "wind": "Wind",
    "wind_chill": "Wind Chill",
    "heat_index": "Heat Index",
    "dew_point": "Dew Point",
    "rain_today": "Rain Today",
    "rain_rate": "Rain Rate",
    "fence_temperature": "Outside Temperature Fence",
    "fence_humidity": "Outside Humidity Fence"
}

class WeatherParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.capture = None
        self.buffer = []
        self.label = None
        self.timestamp = None
        self.readings = {}
        self.current = False
        self.finished = False

    def handle_starttag(self, tag, attrs):
        classes = dict(attrs).get("class", "").split()

        if tag == "p" and "lastupdate" in classes:
            self.capture = "timestamp"
        elif tag == "table" and self.current:
            self.label = None
        elif self.current and not self.finished:
            if tag == "td" and "label" in classes:
                self.capture = "label"
            elif tag == "td" and "data" in classes:
                self.capture = "data"
            else:
                return
        else:
            return

        self.buffer = []

    def handle_data(self, data):
        if "Current Conditions" in data and not self.finished:
            self.current = True
        if self.capture:
            self.buffer.append(data)

    def handle_endtag(self, tag):
        if tag == "table" and self.current:
            self.current = False
            self.finished = True

        if tag not in ("td", "p") or not self.capture:
            return

        value = "".join(self.buffer).strip()

        if self.capture == "timestamp":
            self.timestamp = value
        elif self.capture == "label":
            self.label = value
        elif self.capture == "data" and self.label:
            self.readings.setdefault(self.label, value)
            self.label = None

        self.capture = None

_cache = None
_cache_time = 0
_lock = Lock()

def get_weather(url, station, timezone, timestamp_format, labels):
    global _cache, _cache_time

    zone = ZoneInfo(timezone)
    fields = FIELDS | labels

    with _lock:
        if _cache is None or monotonic() - _cache_time >= CACHE_TTL:
            parser = WeatherParser()

            with urlopen(url, timeout=5) as response:
                html = response.read(1024 * 1024 + 1)

            if len(html) > 1024 * 1024:
                raise ValueError("Weather page exceeds size limit")

            parser.feed(html.decode("utf-8"))

            if not parser.timestamp:
                raise ValueError("Missing weather timestamp")

            if fields["temperature"] not in parser.readings:
                raise ValueError("Missing current conditions")

            observed = datetime.strptime(
                parser.timestamp, timestamp_format
            ).replace(tzinfo=zone)

            result = {
                "station": station,
                "timestamp": observed.isoformat()
            }

            for key, label in fields.items():
                result[key] = parser.readings.get(label, "N/A")

            _cache = result
            _cache_time = monotonic()

        result = dict(_cache)

    observed = datetime.fromisoformat(result["timestamp"])
    age = datetime.now(zone).timestamp() - observed.timestamp()

    result["age_seconds"] = round(age)
    result["fresh"] = -60 <= age <= STALE_SECONDS
    return result
