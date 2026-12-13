# Cloud File Manager

A full-stack file workspace for uploading, previewing, downloading, renaming, and deleting files. The cloud setup stores private objects in **Amazon S3** and records file ownership, metadata, and activity in **MongoDB**.

The [live browser demo](https://cloud-file-manager-henna.vercel.app) starts with sample files. It uses IndexedDB on your device, so you can try the workflow without setting up a cloud account.

![Cloud File Manager dashboard with upload controls, sample files, and the activity navigation](docs/dashboard.png)

## Features

- **Upload** one or more files by browsing or dragging them into the workspace. Each file can be up to 25 MB.
- **Find and preview** files with search, document and image filters, and inline previews for common images, text, CSV, and JSON.
- **Rename, download, and delete** files with an activity list that records what happened.
- **Keep files separate by account.** Local and cloud accounts use password hashing, HTTP-only sessions, and owner checks for file operations.

## Architecture

```mermaid
flowchart LR
    UI["React workspace"] --> API["Express API"]
    API --> DB["MongoDB metadata and activity"]
    UI -->|"Signed PUT and GET"| S3["Private Amazon S3 objects"]
    API -->|"Sign links and verify uploads"| S3
```

| Mode | File bytes | Metadata | Sign-in |
|---|---|---|---|
| Browser demo | IndexedDB | IndexedDB | Opens directly in the browser |
| Local | Local disk | Local JSON file | Local accounts |
| Cloud | Private S3 bucket | MongoDB | Invite-based account creation |

In cloud mode, Express checks the account and creates an upload intent. The browser sends file bytes directly to S3 with a **five-minute signed PUT URL**. The signature binds the accepted byte count, MIME header, and a condition that prevents overwriting an existing object. The API checks the object before listing the file. Preview and download URLs expire after **one minute**. The activity records that a download link was requested.

The stack is React, Vite, Node.js, Express, MongoDB, and AWS SDK v3.

## Run locally

Use Node.js **22.12+** within the Node 22 release line.

```bash
npm ci
npm run build
npm start
```

Open [http://127.0.0.1:8080](http://127.0.0.1:8080). Create a local account or choose **Try the browser demo**. Local account data and files are stored in the ignored `.data/` directory. For development, run `npm run dev:api` and `npm run dev` in separate terminals.

```bash
npm test
```

The tests exercise the local upload-to-deletion workflow, verify that another account cannot access a file, and check the signed S3 request constraints with test credentials.

## Configure cloud storage

Copy [`.env.example`](.env.example) to `.env` for local configuration. On Vercel, set these values in the project's environment settings.

| Variable | Cloud configuration |
|---|---|
| `STORAGE_MODE` | Set to `cloud`. A Vercel deployment without this setting runs the browser demo. |
| `MONGODB_URI`, `MONGODB_DB` | MongoDB connection and a database dedicated to this app. |
| `AWS_REGION`, `S3_BUCKET` | Region and name of a private S3 bucket. Keep Block Public Access enabled. |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN` | Server-side AWS credentials when an execution role is unavailable. Keep them out of Git. |
| `APP_ORIGIN` | Exact HTTPS origin of the deployed app, with no trailing slash. |
| `SIGNUP_INVITE` | A private invite code of at least 12 characters. |

Give the app `s3:PutObject`, `s3:GetObject`, and `s3:DeleteObject` access on the bucket's `cloud-files/*` object prefix. For browser uploads and previews, add an S3 CORS rule for your exact application origin. For example:

```json
[
  {
    "AllowedOrigins": ["https://your-app.example"],
    "AllowedMethods": ["PUT", "GET"],
    "AllowedHeaders": ["Content-Type", "If-None-Match"],
    "MaxAgeSeconds": 300
  }
]
```

The Vercel configuration serves the Vite build and routes `/api/*` to the Express handler. Deploy normally to preview the browser demo, or configure the cloud environment variables and redeploy for private S3 uploads.

An upload that reaches storage and is abandoned before verification can leave an unlisted pending object. For ongoing cloud use, include abandoned-upload cleanup in your storage maintenance.

## Source layout

| Path | What it contains |
|---|---|
| `src/` | React interface, API client, and IndexedDB demo |
| `server/` | Express routes, sessions, metadata stores, and storage adapters |
| `api/index.mjs` | Vercel serverless entry point |
| `test/` | Local lifecycle and S3 URL signing tests |
