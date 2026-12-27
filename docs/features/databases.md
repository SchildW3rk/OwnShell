# Databases

The **Database** tab connects to **PostgreSQL**, **MySQL**, **SQLite**, **Redis** and **MongoDB**.

![SQL editor, history and results](/screenshots/database.png)

## Connections

- Fill in host, port, user, password and database, or paste a connection URI (`postgres://`, `postgresql://`, `mysql://`, `redis://`, `rediss://`, `mongodb://`, `mongodb+srv://`).
- Passwords are encrypted with your master password.
- **SSL** has three modes per connection:
  - **Disabled**.
  - **Require (verify certificate)**: encrypts and checks the server certificate and host name. This is the default when you turn SSL on.
  - **Require, don't verify**: encrypts but accepts any certificate. Marked with a warning, because anyone between you and the server could impersonate it.
- Optionally add a **CA certificate** (paste the PEM or choose a file) for servers signed by a private CA. It is stored encrypted; the app shows only that a CA is set and its fingerprint.
- Through an SSH host, the certificate is checked against the database host name, not the local tunnel address.
- MySQL can only verify the certificate against a host name. With an IP address as host (also through an SSH host), use **Require, don't verify** or enter the name from the certificate.
- PostgreSQL and MySQL connections saved with SSL on before these modes existed never verified the certificate. They keep working as **Require, don't verify** and show a one-time hint so you can switch them.

### SQLite files

Pick a local file, or a file on a saved SSH host (browse it over SFTP or type the path). A remote file is downloaded into a private temporary folder and opened **read-only**; the copy is deleted when you disconnect. Changes are never written back to the server.

### Through an SSH host

Choose a saved SSH host and OwnShell forwards a local port on `127.0.0.1` to the database through that host (jump hosts included). You can also connect to a database that runs in a Docker container on the host: OwnShell looks up the container's address with `docker inspect`. The SSH connection closes when the last database connection using it disconnects.

### Read-only mode

Turn on **read-only** per connection to protect production data:

- **SQL** (query editor): the database enforces it. PostgreSQL runs each query as a single statement in a read-only transaction; MySQL and MariaDB set the session and the transaction to read-only and accept one statement at a time; SQLite files open read-only. In addition, only one `SELECT`, `WITH`, `SHOW`, `DESCRIBE` or `EXPLAIN` statement runs, without write keywords or functions that write files or change server settings (such as `INTO OUTFILE`, `LOAD_FILE` or `set_config`).
- Row edits, inserts and deletes, schema changes and imports are blocked, and the database's own command-line shell cannot be opened.
- The strongest protection is a database user with read rights only; use one for production data.
- **MongoDB**: document and collection writes are blocked; aggregations with `$out` or `$merge` are blocked.
- **Redis**: all write operations are blocked.
- Exports still work.

Read-only mode protects against mistakes. The strongest protection is a database user that only has read permissions: use one for production data.
## Tables and queries

- Browse tables in a paginated grid. Double-click a cell to edit it. Rows can be deleted when the table has a primary key.
- The query console has syntax highlighting and table name completion. **⌘↩** runs the whole editor content. Drag the divider to resize the editor and results. Opening history keeps the results in place.
- **Query history** is saved per connection (up to 100 entries), including failed queries, with time and row count. Passwords, tokens, keys and credentials in connection URIs are redacted before saving. Clear it per connection.

## Schema tools

- PostgreSQL: create and drop databases, schemas and tables.
- PostgreSQL, MySQL and SQLite: the create-table dialog covers name, type (per engine), length, nullable, primary key, default and unique. Defaults like `NULL`, `CURRENT_TIMESTAMP`, `NOW()` and numbers are used as-is; anything else is saved as text.
- Create database users with access levels (login, read, read/write, admin) for PostgreSQL, MySQL, MongoDB and Redis.
- Existing tables cannot be altered in OwnShell.

## Import and export

Database dumps use the official tools:

| Engine | Tools |
| --- | --- |
| PostgreSQL | `pg_dump`, `psql` |
| MySQL / MariaDB | `mysqldump`, `mysql` (or `mariadb-dump`, `mariadb` where only those exist, as in MariaDB 11) |
| MongoDB | `mongodump`, `mongorestore` |
| Redis | `redis-cli --rdb` (export only) |
| SQLite | built in, no tool needed |

- Export to `.sql` or `.sql.gz` (schema only, data only, selected tables and `pg_dump` options). A PostgreSQL data-only export leaves out `--clean` and `--create` (`pg_dump` cannot combine them with `--data-only`), so it holds only rows.
- MongoDB exports a binary archive (`mongodump --archive` of the connection's database); *Compressed* gzips it once (`--gzip`). Import such an archive with `mongorestore`; archives from older OwnShell versions that were gzipped twice import as well.
- Exports also work on read-only connections; imports are blocked there.
- Import `.sql` / `.sql.gz`, optionally after clearing the target first:
  - **PostgreSQL**: *Clear all data* empties every table in all schemas of the database with one `TRUNCATE ... RESTRICT` (a partitioned table with its partitions, inheritance parents without their children, which are listed themselves). The tables are locked first, so no partition can be attached meanwhile. If a partition, at any level, belongs to an extension or a system schema, either mode fails and names it, because emptying or dropping its partitioned table would empty or drop it too. The same applies to a table that is a partition of such a table. The list of tables is fixed when the clear starts; tables created meanwhile are not touched. A foreign table (`postgres_fdw`) that is a partition is cleared with its partitioned table: *Clear all data* also empties the remote table, as PostgreSQL's `TRUNCATE` does; *Drop & recreate* removes only the local definition. *Drop & recreate* drops every table, view, materialized view, sequence and foreign table there with `RESTRICT`. System schemas and objects that belong to an extension stay; schemas, functions and types stay. Nothing outside this set is emptied or dropped: if another object depends on it, such as an extension's table with a foreign key to one of the tables, or a function or type that uses a table's row type, the clear fails, names the object, and the import does not start. Either runs in one transaction: if one object cannot be cleared (for example a missing permission), nothing is.
  - **MySQL / MariaDB**: every table (and, when dropping, every view) of the connected database, with foreign key checks off; other databases on the server are not touched. It stops at the first error, and what was cleared before it stays cleared.
  - **SQLite**: every table (and, when dropping, every view and trigger), in the same transaction as the import.
  - MongoDB imports cannot clear first.
- PostgreSQL and MySQL imports stop at the first SQL error and report it; statements before it may already have been applied. OwnShell first checks the whole file and refuses client commands (such as `\!` or `system`), `LOAD DATA`, client encodings such as SJIS, BIG5 or GBK, and PostgreSQL strings with a backslash right before a quote outside `pg_dump` output (`pg_dump` in the default COPY format or with `--inserts` imports normally; `--rows-per-insert` does not). Owner changes (`ALTER ... OWNER TO`) are skipped.
- SQLite exports a SQL dump (like `sqlite3 .dump`). An import runs in one transaction, so a failing import leaves the database unchanged.
- Redis exports an RDB snapshot. To restore it, stop Redis on the server and replace its `dump.rdb`; OwnShell does not import RDB files. `redis-cli` cannot check the server's host name, so a Redis export with SSL needs the mode **Require, don't verify**.
- PostgreSQL, MySQL and Redis passwords reach the dump tools through stdin and environment variables, never through the command line, so other users on the server cannot read them with `ps`.
- PostgreSQL, MySQL, Redis and MongoDB dumps use the connection's SSL mode and CA certificate. Verifying without a CA uses the system trust store with PostgreSQL 16+ tools and the MongoDB Database Tools; MySQL tools need the CA certificate to verify. *Require, don't verify* turns off the certificate and host name checks (MongoDB: `--tlsInsecure`). A MongoDB connection string with `tls=false` and an SSL mode other than off make the tools refuse to start. In Docker mode the tools run inside the container (`docker exec`), reach the database on its loopback; exports and the interactive shell keep the container's client defaults, imports ignore option files; the port must be the one the database listens on inside the container.
- MongoDB exports and imports connect like the explorer: a direct connection with a saved connection string uses it (replica set, `mongodb+srv`, options) with the connection's database; otherwise host and port, authenticating against the auth database (default `admin`). When the connection's database differs from the one in the string, the tools keep the auth database the string used: its `authSource`, else the `mongodb+srv` DNS record's, else the string's database, else `admin`. The password goes into a private temp file for the tool, never onto the command line.
- For connections through an SSH host, the tools run **on the server** and the dump is streamed to your Mac, so they must be installed there. For direct connections they must be installed on your Mac. OwnShell tells you which tool is missing.

## Redis

Browse keys with a pattern (`SCAN`) and filter by type (string, hash, list, set, sorted set). View and edit values, rename keys, set or remove a TTL and delete keys. Server info and database stats are available. The browser uses database 0.

## MongoDB

### Query Builder

Select a collection in the MongoDB explorer and click **Query Builder** next to the document count. Edit a field on the left to highlight the corresponding `mongosh` code on the right. The explanation below the code follows the selected step. Only **Run** or **⌘↩** sends the query to MongoDB. The builder is read-only and displays up to 500 results.

**Example using the `drinks` collection**

Which three drinks with at least four stars cost the least?

1. Under **Filter**, click **Condition**. Enter `rating`, select `≥ $gte` and set the value to `4`. This includes drinks rated exactly four stars.
2. Under **Sort**, replace `_id` with `price` and choose **Ascending**.
3. Set **Limit** to `3` and click **Run**. Try changing the rating to `5` and watch the first line of code change.

![Filter, sort and limit with live code and the three lowest-priced drinks](/screenshots/mongo-query-en.png)

**Join collections**

What is the average price in each active category? Keep the `rating ≥ 4` filter. Disable the previous sort and limit so all matching drinks count.

1. Choose **Add stage → Join** (`$lookup`). Match `categoryId` to `_id` in the `categories` collection. Set **Embed as** to `categories`.
2. Inside the target collection, add a filter for `active = true`. Use **Unwind array** (`$unwind`) on `categories` to get one document per match. Leave empty arrays out.
3. Choose **Group** (`$group`) and group by `categories.name`. Keep the count and add a **Metric** called `average` using `$avg` on `price`. Sort by `average` and run the query.

![Nested filter in the joined collection and average prices by category](/screenshots/mongo-lookup-en.png)

The preview switches from `find()` to `aggregate()` for these stages. You can also nest filter groups, append documents from another collection with **Union** (`$unionWith`) or enter a custom stage as JSON.

Click a stage in the code preview to expand the matching step in the builder. This does not run the query.

**Save and edit queries**

Click **Save** or press **⌘S** and give your query a name. Use **Open** on the same connection, database and collection to edit it later. Keep the name to update the original or enter a new name to save a copy. OwnShell encrypts drafts locally and includes them in your [backup](/advanced/backup-restore).

Search saved queries by name. The encrypted list shows the number of steps for queries saved or restored with OwnShell 2.5.0 or later.

### Documents and JSON queries

Browse collections (create and drop), filter documents with a JSON query, page through results, and insert, edit or delete documents in a JSON editor.

Run **aggregation pipelines** on a collection: a JSON array of stages. Extended JSON such as `{"$oid": "…"}` or `{"$date": "…"}` is supported. Up to 500 results are shown. On read-only connections, pipelines with `$out` or `$merge` are blocked.

## External CLI

For direct connections, open `psql`, `mysql`, `mongosh`, `redis-cli` or `sqlite3` in a local terminal with the connection details filled in. `mongosh` asks for the password in the terminal: it only takes a password on its command line, where other programs on your Mac could read it.

- PostgreSQL: a host that is a socket directory (such as `/var/run/postgresql`) opens `psql` over the local Unix socket. The database name is passed as a name only, so it cannot change the host or the SSL settings.
- Redis: `redis-cli` cannot check the server's host name, so the shell for a connection with SSL needs the mode **Require, don't verify**.
