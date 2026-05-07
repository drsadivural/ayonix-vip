UPDATE public.gateway_releases SET is_latest = false WHERE is_latest = true;
INSERT INTO public.gateway_releases (version, is_latest, windows_url, windows_filename, macos_url, macos_filename)
VALUES (
  '1.0.79',
  true,
  'https://downloads.ayonix.com/gateway/v1.0.79/AyonixCameraGateway-Setup-1.0.79.exe',
  'AyonixCameraGateway-Setup-1.0.79.exe',
  'https://downloads.ayonix.com/gateway/v1.0.79/AyonixCameraGateway-1.0.79.dmg',
  'AyonixCameraGateway-1.0.79.dmg'
);