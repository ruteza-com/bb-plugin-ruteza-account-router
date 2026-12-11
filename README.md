# Ruteza Account Router

Account pools for projects. Connect Codex, OpenAI API, Claude, and Gemini, set priorities, and switch accounts when quotas run out.

## Install in BB

Open the BB Community marketplace and search for **Ruteza Account Router**. Open the installed plugin and use the sidebar shortcut to open its settings. The plugin needs BB 0.51 or newer and access to your provider. Codex device sign-in also needs Codex CLI on the primary host.

If another plugin supplies the Codex account pool, migrate an idle chat first. Give running sessions time to finish. A session that still points to a disabled pool can return HTTP 503 until it is resumed with the new route. Review the active pool before switching other chats.

Under **General**, set the default pool for projects that inherit it. Under **Projects**, choose an override or opt out of pooling. Save changes. Pool priorities apply to the next request, including in an existing chat. The router filters accounts by provider and keeps failover inside the selected pool.

## Connect an account

Open **Accounts → Connect new account** and choose a provider.

| Option | How to connect | Where it routes |
| --- | --- | --- |
| Codex via ChatGPT | Sign in with a device code from Codex CLI | Codex through the ChatGPT account |
| OpenAI API | Enter a project API key from the OpenAI platform | Codex or a Responses API client through the OpenAI API |
| Claude | Enter an Anthropic API key | Claude Code or an Anthropic Messages API client |
| Gemini | Enter a Gemini API key | A Chat Completions client through the standalone router |

API keys are checked against the selected provider's models endpoint. A restricted key needs access to list models and to make requests to the intended API. Requests using the OpenAI API option use the API project's billing and limits.

In **Pools**, add the accounts you want to use and set their order. In **Projects**, select a pool and save. Before each request, the router reads the current order and selects an account compatible with the request. When a provider returns HTTP 401 or 429, the router tries other compatible accounts in the same pool.

## Standalone mode

Use Node.js 22 or later. To add a profile from the terminal, run one of these commands with a profile name of your choice. The API key commands read a key from standard input. Pass it from your password manager.

```sh
node connect.mjs codex work
node connect.mjs openai work-api
node connect.mjs claude claude-work
node connect.mjs gemini gemini-work
```

Set the profile names and project assignment in a copy of `example-config.json`. Set `RUTEZA_ROUTER_TOKEN` to an independent token of at least 32 characters and run:

```sh
node dist/standalone.mjs example-config.json ruteza
```

The service listens at `127.0.0.1:43127`. Clients pass the same token as a Bearer credential. The process serves one project and reads its configuration on each request. Set `RUTEZA_ROUTER_PORT` to change the port.

Profiles live in `~/.ruteza-ai/account-router/accounts`. The plugin adapter uses the host application for project settings and the Codex and Claude Code integrations. Use **Language** in the plugin settings to switch between English and Russian. The plugin saves the selection.

## Manage connected accounts

Open an account in **Accounts** to see its limits and pool membership. The router fetches available Codex subscription limits from ChatGPT and shows the remaining quota, reset time and time of the last reading. API request limits come from provider responses. See the provider dashboard for the billing balance.

**Pause in pools** skips the account and keeps its sign-in and pool memberships. **Resume in pools** makes it eligible for new requests. **Disconnect account** removes the local sign-in and the account's pool memberships after confirmation. **Sign in again** renews the Codex connection for the same ChatGPT account.


## Routing details on replies

On replies routed through the plugin, hover the response to see the recorded pool and internal account name beside the message actions. When available, the sign-in email also appears. Earlier messages with no recorded routing data have no label. The background model evaluator has its own routing record.

You can rename an account without changing its sign-in or pool membership. Remaining limits and reset times come from the provider. The plugin does not offer a manual quota reset.

## Help

[Ruteza](https://ruteza.com/) · [Report an issue](https://github.com/ruteza-com/bb-plugin-ruteza-account-router/issues)
