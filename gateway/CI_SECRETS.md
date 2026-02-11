# CI/CD Secrets Configuration

The GitHub Actions release workflow requires the following secrets to be set in the repository settings.

## Required Secrets

### Storage (S3 or Cloudflare R2)

| Secret | Description | Example |
|--------|-------------|---------|
| `STORAGE_BUCKET` | Bucket name for storing gateway artifacts | `ayonix-releases` |
| `STORAGE_ENDPOINT` | S3-compatible endpoint URL | `https://xxx.r2.cloudflarestorage.com` or `https://s3.amazonaws.com` |
| `STORAGE_ACCESS_KEY` | S3/R2 access key ID | `AKIAIOSFODNN7EXAMPLE` |
| `STORAGE_SECRET_KEY` | S3/R2 secret access key | `wJalrXUtnFEMI/K7MDENG/...` |

### Supabase (for updating release manifest)

| Secret | Description |
|--------|-------------|
| `SUPABASE_URL` | Your Supabase project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | Service role key for updating manifest |

### macOS Signing (optional but recommended for production)

| Secret | Description |
|--------|-------------|
| `MACOS_CODESIGN_IDENTITY` | Apple Developer ID (e.g., `Developer ID Application: Ayonix Corp (TEAMID)`) |
| `APPLE_ID` | Apple ID email for notarization |
| `APPLE_TEAM_ID` | Apple Developer Team ID |
| `APPLE_APP_PASSWORD` | App-specific password for notarization |

## Setting Secrets

1. Go to your GitHub repository → Settings → Secrets and variables → Actions
2. Click "New repository secret" for each secret above
3. For Cloudflare R2, create an R2 bucket and API token with read/write access
4. For AWS S3, create an IAM user with `s3:PutObject` and `s3:GetObject` permissions

## Triggering a Release

```bash
# Tag and push to trigger the workflow
git tag v1.0.0
git push origin v1.0.0

# Or manually trigger via GitHub Actions UI with a version input
```
