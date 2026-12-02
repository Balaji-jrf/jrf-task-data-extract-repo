# jrf-task-data-extract-repo

## Deploy the frontend with AWS Amplify

The Amplify build spec in `amplify.yml` targets the Create React App project in
`frontend/`. Set the Amplify environment variable `AMPLIFY_MONOREPO_APP_ROOT` to
exactly `frontend` so it matches the `appRoot` in the build spec. Amplify then
installs dependencies with `npm ci`, builds with `npm run build`, and publishes
the `frontend/build` output.
