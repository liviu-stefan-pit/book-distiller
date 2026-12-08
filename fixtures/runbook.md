# Deploy Runbook

This runbook describes how the payments service is deployed to production and how a failed deploy is rolled back by the on-call engineer.

## Before you deploy

Check that the build is green and that the database migration has been reviewed by a second engineer. A deploy must not start while an incident is open, because the dashboards are needed for the incident.

## Deploy

Run the deploy command from the release branch. The command waits until every instance reports healthy before it returns.

```bash
deployctl release --service payments --wait 300
```

The wait is 300 seconds. If an instance has not reported healthy by then, the command exits with code 2 and leaves the old version serving traffic.

## Roll back

Roll back when the error rate stays above 2 percent for five minutes after the deploy. The rollback restores the previous image and does not undo the database migration.

| Signal | Threshold | Action |
| --- | --- | --- |
| Error rate | 2 percent for 5 minutes | Roll back |
| p99 latency | 800 ms for 10 minutes | Page the owner |
