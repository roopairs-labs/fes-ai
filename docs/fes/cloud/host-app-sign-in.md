# Signing in from a host app

An app of its own (a "host app") can open FES AI for one of its users without a
second sign-in. It signs a short pass, and the browser brings that to FES AI.
When the app turns AI off, the sessions its passes opened end here.

It is **off**. It works only while the Convex variable `FES_HOST_APPS` names the
app, and no app is named. This repository is public, so real apps go in the
variable and never in a file here.

## Who it signs in

Only someone who already has an account with an active seat, and only through a
link between that account and the host app's user that was made beforehand. A
pass never creates an account, a seat or a role, and an email in it is ignored.
Our own staff can't sign in this way.

If someone else is signed in to FES AI in that browser, they are asked before
anything changes.

## Before the first app is registered

Both are in Clerk's dashboard, and both have to be true or this isn't safe to
turn on:

- **Convex gets Clerk's own session token.** That is so once Clerk's Convex
  integration puts `"aud": "convex"` in the session token. A token from a JWT
  template doesn't say which session it is for
  ([Clerk](https://clerk.com/docs/guides/sessions/jwt-templates)). With one of
  those no pass works, and someone who has tried a pass is refused in their own
  sessions too, because the two can't be told apart. To check, look at a token
  the web app sends to Convex: it has to have a `sid`.
- **The webhook also gets `session.created`.** Once someone has come in with a
  pass, a new session of theirs is refused until we know whose it is, and the
  webhook is how we learn that a sign-in was their own. Without it they can't
  sign in by themselves any more.

## Registering an app

```json
[
  {
    "issuer": "https://acme-jobs.example",
    "name": "Acme Jobs",
    "origin": "https://app.acme-jobs.example",
    "publicKeys": [{ "kty": "EC", "crv": "P-256", "x": "...", "y": "..." }],
    "mcpUrl": "https://mcp.acme-jobs.example/mcp"
  }
]
```

| Field | What it is |
|---|---|
| `issuer` | What the app writes in a pass's `iss` |
| `name` | What people call the app. They see it when they are asked to switch accounts |
| `origin` | The one site the app sends people from, as a browser writes it: `https`, no path, no slash at the end |
| `publicKeys` | Its public keys (ES256). To change keys, list both, have the app switch, then take out the old one. A key with its private half (`d`) is refused |
| `mcpUrl` | Optional. The app's MCP server, exactly as people connect it here. When it answers that AI is off ([Connected apps](./connected-app-config.md)), that ends the person's session too |

An entry with any mistake is ignored as a whole, and the backend log says which
one by its position. Taking an entry out stops that app at once, and the
sessions it opened, without a deploy.

## Linking a person

By hand, once you know that both are the same person:

```sh
bunx convex run hostApps/links:link '{"issuer": "https://acme-jobs.example", "hostUserId": "acme-7", "userId": "user_..."}'
bunx convex run hostApps/links:unlink '{"issuer": "https://acme-jobs.example", "hostUserId": "acme-7"}'
```

`hostUserId` is the app's own id for the person, one that never goes to somebody
else. `userId` is their Clerk id. Removing a link ends the sessions that came
through it.

## What the app sends

A form post from a page on its `origin`. Not a link: a pass in an address would
stay in the browser's history.

```html
<form method="post" action="https://<this FES AI>/host-sign-in">
  <input type="hidden" name="pass" value="..." />
  <button>Open FES AI</button>
</form>
```

The pass is a JWT, signed with ES256, with `"typ": "fes-host-sign-in+jwt"` in its
header.

| Claim | What it is |
|---|---|
| `iss` | The app's `issuer` |
| `aud` | This FES AI's address, as in `SITE_URL`, without a slash at the end. One text, not a list |
| `sub` | The app's id for the person |
| `company` | The app's id for the company the person is working in, as text. Notices use the same one |
| `jti` | A new random id for each pass: 16 to 128 letters, digits, `-` or `_` |
| `iat`, `exp` | When it was made and when it ends, at most 30 seconds apart |
| `nbf` | Optional |

- **Make it when the button is pressed**, not when the page loads.
- **Clocks.** There is no leeway. An app whose clock may run ahead sets `iat` a
  few seconds back.
- **Referrer policy.** On a page with `no-referrer` the browser hides where a post
  comes from, and the pass is refused.

## What happens to it

1. `apps/v2/app/host-sign-in/route.ts` takes the post and hands the pass and the
   browser's `Origin` to Convex.
2. `packages/backend/convex/hostApps/signIn.ts` checks the signature, the origin,
   the address and the times, before it reads anything. Then, in one
   transaction, it marks the pass as used and looks for the link and the seat.
3. The web app asks Clerk which sessions the person has now and tells Convex.
   Those stay their own. Then it has Clerk make a sign-in token for that account.
   Clerk takes it once, within two minutes. This is Clerk's documented way to
   start a session for an existing user from a server.
4. The browser goes on to `/host-sign-in/open` with nothing in the address. The
   token waits in a cookie that no script can read, until that page uses it.
5. That page ties the new session to the pass. Until it has, or Clerk's webhook
   has, Convex refuses the session.

Someone with a second factor still has to enter it, on the usual sign-in page.

Every refusal looks the same to the person. The reason is in the backend log,
as `[host apps] pass refused`, without the pass or the person. After 30 refusals
in a minute for one app, more are refused without a trace. A good pass always
gets through.

## When the app turns AI off

Clerk's session doesn't end, but it stops counting here. Convex refuses it
everywhere: sending, reading chats, starting one, trying a reply again and
approving. A running reply stops and says why, and an approval that was waiting
can't run. The page says that the session from the app has ended. Nothing is
deleted.

Only sessions from that app and that company end. The person's own sign-in stays,
and so do other companies.

They get back in with a new pass, made after AI was turned off. One made before
that is refused.

### The notice

The app's server tells ours, from server to server:

```
POST https://<this FES AI's Convex site>/host-apps/notice
```

The body is a JWT and nothing else, signed with the same key as a pass, with
`"typ": "fes-host-notice+jwt"` in its header.

| Claim | What it is |
|---|---|
| `iss`, `aud`, `jti` | As in a pass |
| `iat`, `exp` | At most 5 minutes apart |
| `company` | The company, as in a pass |
| `ai` | `"on"` or `"off"` |
| `at` | When that was so, in milliseconds. Not later than `iat` |

- **`off`** goes out the moment AI is turned off, and again until it gets a 200.
  Sending it again takes a new signature and the first `at`.
- **`on`** goes out every 5 minutes for each company that has AI on. One with
  nobody here is fine.
- **Order.** The newest `at` counts, and `off` wins a tie. So a notice can come
  twice, late or out of order.

| Answer | What it means |
|---|---|
| 200 | Taken, also when it was old news |
| 401 | Refused. The reason is in the backend log |
| 404 | No app is registered |
| 429 | Too many refused ones this minute. A good one is always taken |

### When no notice arrives

A session lasts 15 minutes from the app's last pass or `on`, and only the app can
make it longer. So if every notice is lost, access ends **at most 15 minutes**
after the app last said that AI was on.

The app's MCP server can be quicker: once it answers a call from such a session
with its "AI is off" code, the person's sessions from that company end. If the
app itself still says that AI is on, a new pass lets them in again, and the chat
says that AI is off in the app each time it is asked.

### What it can't tell

Clerk doesn't say how a session was made. So when the person signs in by
themselves within about three minutes of a pass, that session counts as the
app's too, and ends with it. They can sign in again after that.

With two passes in those minutes, for two apps or two companies, it can't tell
which one a session came from. The page says so for the one it opens. Any other
session from then stays refused, and signing in again later works.
