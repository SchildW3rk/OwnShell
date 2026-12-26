# Files: SFTP & S3

## SFTP

The **Files** tab of a session shows your Mac on the left and the server on the right. *SFTP Only* hosts open the same dual-pane browser on their own.

![Dual-pane SFTP browser](/screenshots/sftp.png)

- Choose a local transfer folder with **Choose folder**. Use the magnifying glass in either list to filter its entries. Folders appear first.
- Select files or folders with the checkboxes, check the destination above the lists and choose **Upload** or **Download**. You can also drag files between the panes.
- Right-click: **Download**, **Copy to other pane**, **Edit**, **Rename**, **Edit permissions**, **Delete**.
- Toolbar: **Refresh**, **Upload**, **New file**, **New folder**.
- **Edit permissions** shows owner/group/others checkboxes with a live octal preview.

::: warning
Existing files with the same name can be overwritten. Before retrying a failed transfer, check the path in the confirmation dialog.
:::

### Transfer queue

The transfer bar appears when you queue a transfer and hides when the queue is empty. Failure notices stay visible until you dismiss them with **×**. Open **⌘K → Transfer history** to see the last 100 transfers, including failures you dismissed.

Expand a failed transfer to see both paths or copy the error. **Retry transfer** requires the original connection, a valid local selection and a suitable destination. OwnShell checks these again when you confirm. If access has expired, select the local file or folder again and queue a new transfer.

Transfers run in a queue, 3 at a time. Each transfer can be paused, resumed or cancelled, and all transfers of a host can be cancelled at once. A resumed transfer starts the file again from the beginning.

You can also grant access by dragging local files from Finder into OwnShell. After restarting OwnShell, select the local file or folder again. You can cancel the old entry in the queue.

### Editor

Double-click a text file (known extensions, dotfiles, `Dockerfile`, `Makefile`, `Caddyfile`) to open it in the built-in editor with syntax highlighting. ⌘S saves back to the server, Esc closes. Files up to 10 MB can be edited; other files are downloaded.

## S3 and S3-compatible storage

Add an S3 connection with **endpoint URL**, **region**, **access key**, **secret key** and an optional **default bucket**. Keys are encrypted. Use **Test** to check the connection.

- Works with AWS S3 and S3-compatible services such as MinIO. For endpoints outside `amazonaws.com`, OwnShell uses path-style URLs automatically.
- Browse buckets and prefixes with paging. Hover an image to preview it.
- Select objects and **delete** them (after a confirmation).
- **Open in browser** opens the object. **Download** asks the browser to save it. Both use a signed link valid for one hour. Anyone with a copy of the link can access the object while it is valid.

OwnShell's S3 browser does not upload, rename or copy objects.

### CORS editor

Open a bucket's CORS settings to add, edit or delete rules, or remove the whole configuration. Each rule has allowed origins (`*` allowed), methods (GET, PUT, POST, DELETE, HEAD), allowed headers, expose headers and max age (0–86400 seconds). Up to 100 rules per bucket.
