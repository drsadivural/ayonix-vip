
UPDATE public.enrollment_images 
SET image_url = regexp_replace(
  image_url, 
  '^https://[^/]+/storage/v1/object/public/enrollment-images/', 
  ''
)
WHERE image_url LIKE '%/storage/v1/object/public/enrollment-images/%';
