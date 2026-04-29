I found two separate issues behind the current behavior:

1. The enrollment request is reaching `verification-api/extract-embedding` without a real user JWT. The backend logs show the request contains the publishable/anon key but no `Authorization` token, so the function correctly returns `401 Unauthorized — missing Authorization header`.
2. The face recognition runtime is still configured around Hugging Face URLs/secrets (`HF_ARCFACE_EMBED_URL`, `HF_FACE_DETECT_URL`, `HF_API_TOKEN`). The model registry also stores active face model artifact URLs on Hugging Face.

Plan to fix and migrate:

## 1. Fix the enrollment 401 immediately

- Centralize authenticated backend headers in one reusable client helper instead of duplicating slightly different `getAuthHeaders()` implementations.
- The helper will:
  - read the current session,
  - refresh the session if needed,
  - throw a clear “Please sign in again” error if no user token exists,
  - always include `Authorization: Bearer <user access token>` for protected model/verification calls.
- Replace the duplicated header logic in:
  - `CreatePersonDialog.tsx` enrollment and add-face flow,
  - `Enrollment.tsx` photo search,
  - `useEnrollment.ts` finalize/resync path,
  - `useBatchDedupe.ts`,
  - `useBulkEnrollment.ts`,
  - `useWebcamRecognition.ts`,
  - `preloader.ts` protected person/enrolled-count calls.
- Improve the UI error so it does not show raw backend JSON as the primary message; it should say the session is missing/expired when applicable.

## 2. Add Cloudflare inference provider support

- Extend `verification-api` with a new provider: `cloudflare`.
- Add support for new runtime secrets such as:
  - `CF_FACE_DETECT_URL`
  - `CF_ARCFACE_EMBED_URL`
  - `CF_API_TOKEN` or `CF_ACCOUNT_ID`/worker token, depending on the deployed Cloudflare endpoint format.
- Provider priority will become:

```text
Cloudflare configured -> use Cloudflare
else FastAPI configured -> use local/server inference
else Hugging Face configured -> legacy fallback
else disabled
```

- Update `/provider-status` to report Cloudflare when active.
- Update `/detect-face` and `/extract-embedding` to call Cloudflare endpoints with the expected request format, while keeping Hugging Face only as fallback during migration.
- Sanitize Cloudflare/upstream errors the same way as the current Hugging Face error handling, so the UI shows concise actionable errors.

## 3. Copy/host the active face model artifacts in Cloudflare

The current active face models are:

- Face detection: `SCRFD-34GF (Accurate)` from `FD-accurate-34g.onnx`
- Face recognition: `CVLFace ViT-KPRPE (Accurate)` from `FR-CVLVIT.onnx`

I will add a backend migration/utility flow to support Cloudflare-hosted artifacts in the registry:

- Add Cloudflare artifact metadata columns if needed, for example:
  - `cloudflare_artifact_url`
  - `runtime_provider`
  - `runtime_endpoint_url`
  - `copied_to_cloudflare_at`
- Update model-management logic so online face models can be marked as Cloudflare-hosted.
- For the actual model copying, I will implement the app-side/backend integration hooks, but Cloudflare storage/worker credentials must exist as project secrets before the app can upload/copy private model files there. If the credentials are already available, I will use them; if not, I will request them in the implementation step.

## 4. Update model management UI labels

- Show “Cloudflare” as the runtime/provider for face models once configured.
- Keep Hugging Face URLs visible only as legacy/source metadata, not as the active runtime.
- Add clear status badges such as:
  - Runtime: Cloudflare
  - Artifact copied: Yes/No
  - Endpoint reachable: Yes/No

## 5. Validate end-to-end

After implementation, I will validate:

- `/provider-status` reports Cloudflare when configured.
- `/extract-embedding` rejects unauthenticated calls but succeeds with a logged-in session.
- Enrolling a new face succeeds.
- Adding a face to an existing person succeeds.
- Enrollment photo search succeeds.
- Local webcam verification produces matches/events instead of staying on “Analysing”.

Important note: moving model files and inference execution to Cloudflare is not just a code change inside this app. The app can be updated to use Cloudflare and copy/register model artifacts, but a Cloudflare Worker/AI/container endpoint capable of loading/running the ONNX face models must be available and credentials must be configured as backend secrets. If those secrets/endpoints are not already configured, I will request them before completing the migration.