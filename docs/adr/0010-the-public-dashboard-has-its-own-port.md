# The public dashboard has a port of its own

**Status:** accepted (2026-12)

The operator wants a dashboard that strangers can look at, to show what the
machine does. They must not be able to change it, or to see the dashboard the
operator works with. The one address there is cannot be given out: the
dashboard has no login, so whoever reaches it can edit it.

**A second listener serves the public dashboard and nothing else.** It is off
until `--public-port` names its port. The operator forwards that port to the
outside and keeps the other one private.

**The public dashboard is a document of its own**, `public-dashboard.json`, with
the schema and the rules of the private one. The operator edits it from the
private dashboard, under `/public`.

**It has a feed of its own**, which carries a public form of each snapshot. Every
engine address is replaced by an alias. The editor reads the same feed, so a pin
in the public document holds an alias, and no address is ever in it.

## How the public listener stays closed

- **It names what it serves**: the app shell, the embedded files, the public
  document and the public feed. Any other path is a 404. There is no route that
  writes.
- **Its state cannot lead to anything private.** It holds the public document and
  the public feed. A handler that wanted the private document or retention would
  have nothing to ask. `ConfigStore` has a type parameter for its document, so a
  route given the store of the other one does not compile.
- **A new field is decided on.** `src/public/snapshot.rs` takes each struct it
  changes apart field by field. A field added to one does not compile until it says
  there whether visitors get it.
- **The page is told which dashboard it is** by a marker in the app shell, which
  the public listener sets to `public`. A shell without the marker is an error
  there, and never the private one. The page for `public` loads its document and has
  nothing that saves one.

## Considered options

- **A flag on a page of the private document.** One document, and a page is made
  public with one click. But the server does not read the document
  ([ADR-0002](./0002-configuration-is-an-opaque-document.md)). It would have to
  start to, or send every page out and leave it to the visitor's browser to hide
  the private ones.
- **A read-only path on the same port.** Nothing new to forward. But the operator
  would have to expose the port that can write, and each rule in the reverse proxy
  would be the security. One rule missing or too wide, and strangers edit the
  dashboard. A port is either forwarded or not.
- **A login.** It would protect the private dashboard as well. But the dashboard has
  no accounts, on purpose
  ([ADR-0003](./0003-instance-scoped-last-write-wins-configuration.md)), and what is
  shown off is meant to be seen without one.
- **A blocklist on a copy of the private router.** Less to write. But a route added
  later would be public until somebody noticed.

## Consequences

- **Visitors get the figures of every GPU and engine on the host, whichever panels
  the public dashboard shows.** The server does not read the document, so it does
  not know what is shown and cannot leave the rest out. The browser's developer
  tools show all of it, the last 15 minutes included. The operator chooses what is
  drawn, not what is sent.
- **An alias does not keep an address secret.** It keeps the address off the page
  and out of the feed. It is a hash of the address, the same in every release,
  because stored pins hold it. Someone who wants to can work out a LAN address and
  its port from it: to try every private address at the usual ports takes one CPU
  core half a minute. A random salt would prevent that. It would have to be stored,
  and where the state directory cannot be written, each restart would pick another
  and break every pin. Nothing on the public port can be asked by address or by
  alias.
- **The private port is as open as it was.** Nothing here protects it. Anyone who
  reaches it can edit both dashboards.
- **One client can keep every other visitor out.** The public port holds at most
  256 connections open, so that strangers cannot take the file descriptors that the
  private dashboard needs, and at most 100 visitors watch at once. It limits no rate
  and does not tell visitors apart. A limit per address is for the reverse proxy in
  front.
- **A visitor's browser loads the model logos from Hugging Face**, as an operator's
  does.
- **What needs an engine's address is not on the public dashboard.** It has no logs
  and no retention reset, in the editor as well.
- **A pin follows the address.** An engine that moves to another port has another
  alias, and a panel pinned to it says that its engine is gone, as on the private
  dashboard.
- **There are two documents to back up**, and a reset takes one of them.
