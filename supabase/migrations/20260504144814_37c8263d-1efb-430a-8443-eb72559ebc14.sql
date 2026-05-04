UPDATE public.gateway_releases SET is_latest = false WHERE is_latest = true;
INSERT INTO public.gateway_releases (version, release_notes_url, windows_url, windows_filename, is_latest)
VALUES (
  '1.0.75',
  'https://github.com/drsadivural/Ayonix-FRSHUB/releases/tag/gateway-v1.0.75',
  'https://github.com/drsadivural/Ayonix-FRSHUB/releases/download/gateway-v1.0.75/AyonixCameraGateway-Setup-1.0.75.exe',
  'AyonixCameraGateway-Setup-1.0.75.exe',
  true
)
ON CONFLICT (version) DO UPDATE SET
  windows_url = EXCLUDED.windows_url,
  windows_filename = EXCLUDED.windows_filename,
  release_notes_url = EXCLUDED.release_notes_url,
  is_latest = true;