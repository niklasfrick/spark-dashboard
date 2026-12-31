# Configuration API

The dashboard configuration is a single document shared by everyone who opens the
instance, stored at `<state-dir>/dashboards.json`. The server keeps it as opaque bytes.
It never parses or validates the contents, and enforces only a 1 MiB size cap. Writes
are atomic, and the last write wins.

[State directory](./configuration.md#state-directory) says where `<state-dir>` is in
each deployment and how to move it.

> **The document's format is internal and subject to change.** It is the frontend's own
> versioned state, not a stable contract
> ([ADR-0002](./adr/0002-configuration-is-an-opaque-document.md)). Copy the file whole.
> Don't generate or hand-edit it. A document written by a newer build is refused by an
> older one, which falls back to the default preset with a banner rather than failing.

## Backup and restore

**Backing it up is copying the file.** There is deliberately no import or export
feature. Copy the file to bring a configuration to another host, or to keep a snapshot
before you experiment:

```bash
# back up
sudo cp /var/lib/spark-dashboard/dashboards.json ~/dashboards.backup.json

# restore
sudo systemctl stop spark-dashboard
sudo install -o spark-dashboard -g spark-dashboard -m 644 \
  ~/dashboards.backup.json /var/lib/spark-dashboard/dashboards.json
sudo systemctl start spark-dashboard
```

Stop the service first, so that the copy cannot land under a write. **Reload any open
dashboard afterwards.** A browser that still holds the document from before the restore
would put it straight back on its next save.

For a container, use the volume commands in
[docker.md](../deploy/docker/docker.md#saved-dashboards-persistent-state).

## HTTP API

```
GET    /api/dashboard   the document, or 204 when none is stored
PUT    /api/dashboard   replaces it wholesale (204 on success)
DELETE /api/dashboard   removes it, resetting to the default preset (204)
```

```bash
curl -i localhost:3000/api/dashboard                       # read
curl -X PUT localhost:3000/api/dashboard -d '{"pages":[]}' # save
curl -X DELETE localhost:3000/api/dashboard                # reset
```

| Status | Meaning |
| --- | --- |
| `204` on read | Nothing is saved. That is not an error: a fresh install and a reset look identical, and the dashboard renders its default preset for both |
| `404` | No such path under `/api`. The app shell is never served there |
| `413` | The document is over the 1 MiB cap. The stored one stays untouched |
| `500` | The write failed for another reason, such as a full disk |
| `503` | The instance is [read-only](#read-only-instances) |

The API has no login, like the rest of the private dashboard.

## Read-only instances

Every response carries `x-spark-dashboard-read-only`. It is `true` when the state
directory was not writable at startup. Reads still work then, writes are refused with
`503`, and the dashboard shows a read-only banner instead of pretending that a save
succeeded. A write that fails with `500` leaves the header `false`.

## The public dashboard's document

While there is a [public dashboard](./public-dashboard.md), `/api/public-dashboard` does
the same for its document, `<state-dir>/public-dashboard.json`, which you back up in the
same way. Both routes then also answer with `x-spark-dashboard-public-port`, the port it
is served on.
