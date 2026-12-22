# MBNet Homelab Dashboard

A Raspberry Pi dashboard for monitoring system health, Wi-Fi hotspots, remote application reachability, and local weather and radio feeds. Flask serves the dashboard and JSON endpoints. The browser refreshes the cards and the title bar every 30 seconds.

![MBNet Homelab Dashboard running in demo mode](docs/dashboard-demo.png)

## Run the demo

Use Python 3.10 or later on Linux or macOS. From the repository root, run:

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
MBNET_DEMO=1 flask --app app run
```

Open [localhost:5000](http://127.0.0.1:5000/). The demo uses sample data for system status, Wi-Fi clients, weather, and aircraft. The scanner shows an empty recordings list. No feeds or monitoring collector are needed.

## Connect a Raspberry Pi

Copy `config.example.json` to `config.json` and replace the example URLs. Leave unused feed URLs empty. The default config location is the repository root. Set `MBNET_CONFIG` to use a different file.

| Setting | Value |
| --- | --- |
| `status_file` | Absolute path to the JSON file produced by your monitoring collector. The default is `/run/mbnet-dashboard/status.json`. |
| `radio_feed_url` | Base URL serving `/aircraft.json` and `/calls/calls.json`. The scanner displays unencrypted entries with a matching WAV path under `/calls/`. The viewer's browser must be able to reach the WAV URLs. |
| `weather_url` | WeeWX page with a `lastupdate` timestamp and a Current Conditions table that uses `label` and `data` cells. |
| `weather_station`, `weather_timezone`, `weather_timestamp_format` | Display name, IANA timezone, and Python timestamp format string for the weather page. |
| `weather_labels` | Overrides for the field labels used by your WeeWX template. Use the field names in `weather.py` as keys. |
| `links`, `navigation` | URLs for the title-bar readings and sidebar. The sidebar accepts a list of items with `label` and `url`. |

The monitoring collector is a separate component. Use the `system` object in [examples/demo.json](examples/demo.json) as a sample status document and add a fresh ISO 8601 `timestamp` at its root. The dashboard marks system readings stale after three minutes. The remote application cards show HTTP reachability.

For a loopback-only Gunicorn deployment behind an authenticated reverse proxy or a private access layer, run:

```bash
gunicorn --bind 127.0.0.1:8085 app:app
curl -fsS http://127.0.0.1:8085/health
```

Use demo mode for public previews. Live mode can display client names, IP and MAC addresses, infrastructure links, and scanner recordings to anyone who can open the dashboard. Keep `config.json` and real monitoring snapshots out of the repository.

## Project layout

| Path | Role |
| --- | --- |
| `app.py` | Flask routes, configuration, and cached aircraft and scanner feeds |
| `weather.py` | WeeWX parsing, caching, and observation age |
| `templates/` and `static/` | Dashboard layout, styling, icons, and browser updates |
| `examples/demo.json` | Sample data for a standalone portfolio demo |
