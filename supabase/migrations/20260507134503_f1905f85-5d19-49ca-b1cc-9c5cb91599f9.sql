UPDATE public.gateway_releases SET is_latest = false WHERE is_latest = true;
INSERT INTO public.gateway_releases (
  version,
  windows_url, windows_filename,
  macos_url, macos_filename,
  release_notes_url,
  is_latest
)
VALUES (
  '1.0.78',
  'https://github.com/drsadivural/Ayonix-FRSHUB/releases/download/gateway-v1.0.78/AyonixCameraGateway-Setup-1.0.78.exe',
  'AyonixCameraGateway-Setup-1.0.78.exe',
  'https://github.com/drsadivural/Ayonix-FRSHUB/releases/download/gateway-v1.0.78/AyonixCameraGateway-1.0.78.dmg',
  'AyonixCameraGateway-1.0.78.dmg',
  'https://github.com/drsadivural/Ayonix-FRSHUB/releases/tag/gateway-v1.0.78',
  true
);