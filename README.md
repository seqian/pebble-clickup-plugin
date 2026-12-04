# ClickUp for Pebble

A native Pebble plugin that turns spoken Index reminders into ClickUp tasks assigned to the connected user. Get it in the [Pebble App Store](https://apps.repebble.com/clickup_a11d5b61c5f6403fa7d41592).

## Setup

1. Build and install the PBW on a phone with a Pebble app version that supports native plugins.
2. Open the plugin settings and select **Connect ClickUp** if the hosted OAuth connector is configured. For a development or sideloaded build, open **Use a personal API token** and enter the token from **ClickUp Settings → Apps**. The plugin stores credentials in Pebble secure storage.
3. Select an authorized ClickUp Workspace and a default List. Changing Workspaces clears the default List.

Index can override the default by passing a List ID from `reminders/list` or a unique `list_name`. The settings show the Space and Folder path so similarly named Lists are distinguishable. An optional due time uses an RFC 3339 timestamp with an explicit offset and a `timezone` field. ClickUp receives the due time in Unix milliseconds.

## Development

Requires Node.js and a Pebble SDK with native plugin support. CI uses Pebble SDK 4.44.

```sh
npm run build
npm test
npm run check
pebble build
```

Commit the generated `src/plugin/index.js` when changing `src/plugin/template.js` or `src/plugin/core.js`. The PBW has no watch binary. Tests use mocked Pebble and ClickUp APIs.

## Hosted OAuth setup

1. Create a ClickUp OAuth app and set its redirect URI to `https://appstore-api.repebble.com/api/oauth/broker/callback`.
2. Create the ClickUp plugin listing in the Pebble Developer Dashboard. Configure its `clickup` connector with the ClickUp app credentials, authorization URL `https://app.clickup.com/api`, and token URL `https://api.clickup.com/api/v2/oauth/token`. Keep the client secret in the broker.
3. Verify broker authorization and token exchange with a preview install. Then select a Workspace and List and create a task from Index on a phone.

See the [ClickUp authentication guide](https://developer.clickup.com/docs/authentication) and [Pebble plugin publishing guide](https://developer.repebble.com/guides/plugins/publishing-plugins/).

## Releases

GitHub Actions attaches the verified PBW to a GitHub Release for each successful push to `main`. It also publishes new plugin versions to the Pebble App Store using GitHub OIDC. The Pebble Developer Dashboard must authorize `seqian/pebble-clickup-plugin`, workflow `.github/workflows/pebble.yml`, branch `main`. The workflow matches the Pebble listing by the UUID in the PBW. Bump `version` in `package.json` for each new App Store release.
