UPDATE public.gateway_releases SET is_latest = false WHERE is_latest = true;
INSERT INTO public.gateway_releases (version, windows_url, windows_filename, release_notes_url, is_latest)
VALUES ('1.0.76',
  'https://github.com/drsadivural/Ayonix-FRSHUB/releases/download/gateway-v1.0.76/AyonixCameraGateway-Setup-1.0.76.exe',
  'AyonixCameraGateway-Setup-1.0.76.exe',
  'https://github.com/drsadivural/Ayonix-FRSHUB/releases/tag/gateway-v1.0.76',
  true);