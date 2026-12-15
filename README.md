<p align="center"><img src="assets/icon.png" width="128" alt="lite icon"></p>

# lite

A gym tracker for you and your friends. You log workouts, see when your friends are training, and get a nudge when someone hits a PR. There's no public feed, no subscription and no paywall. You run the server yourself.

## Status

Early. The server skeleton runs (health checks, version info, migrations) but has no features yet. The apps don't exist yet. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the plan.

## Run the server

To host it for your friends, follow [deploy/README.md](deploy/README.md). You download one compose file and run a released image, so you don't need this repo.

To work on the server:

```sh
cp .env.example .env   # set POSTGRES_PASSWORD
docker compose up -d --build
curl localhost:8080/v1/meta
```

Details in [server/README.md](server/README.md).

## Planned

- iOS and Android apps from one Expo codebase, with Liquid Glass on iOS and Material 3 on Android
- Wear OS companion app
- Logging that works offline, with sync in the background
- A friends screen: who's training now, everyone's last workout, PR reactions
- PRs, streaks and achievements
- Import from Hevy
- Go + PostgreSQL server in Docker Compose

## License

AGPL-3.0. See [LICENSE](LICENSE). The feather in the icon comes from [Lucide](https://lucide.dev) (ISC).
