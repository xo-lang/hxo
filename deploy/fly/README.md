# hxo hub on Fly.io

A Remote Control hub: terminals publish their sessions to it and its Web UI shows them all.
Fly's edge ends TLS with a real certificate, so the hub (`hxo hub`) listens on plain HTTP inside the machine.
The hub's state (sessions, config) lives on the `hxo_data` volume at `/data`.

```sh
scripts/deploy_fly.sh        # first run creates the app, volume and token; later runs redeploy
```

Name your app in `deploy/fly/.app` (one line; it is not committed), or with `FLY_APP=name`.
`primary_region` in `fly.toml` picks the region of a new app's volume.
The access token is the `HXO_TOKEN` secret, kept locally in `~/.hxo/fly-hub-token`.
Open `https://APP.fly.dev` and sign in with it, and connect a computer (approve
it in the browser that opens):

```sh
hxo daemon --hub https://APP.fly.dev
```
