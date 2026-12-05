import { v2 as cloudinary } from 'cloudinary';
import { env } from '../config/env';

let configured = false;

function ensureConfigured(): void {
  if (!env.cloudinaryCloudName || !env.cloudinaryApiKey || !env.cloudinaryApiSecret) {
    throw new Error(
      'Cloudinary credentials are missing. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET in backend/.env'
    );
  }
  if (!configured) {
    cloudinary.config({
      cloud_name: env.cloudinaryCloudName,
      api_key: env.cloudinaryApiKey,
      api_secret: env.cloudinaryApiSecret,
      secure: true,
    });
    configured = true;
  }
}

export function isCloudinaryConfigured(): boolean {
  return Boolean(env.cloudinaryCloudName && env.cloudinaryApiKey && env.cloudinaryApiSecret);
}

export async function uploadShortToCloudinary(params: {
  videoPath: string;
  thumbnailPath: string;
  jobId: string;
}): Promise<{
  videoUrl: string;
  publicId: string;
  thumbnailUrl: string;
}> {
  ensureConfigured();

  const videoUpload = await cloudinary.uploader.upload(params.videoPath, {
    resource_type: 'video',
    folder: env.cloudinaryFolder,
    public_id: `short_${params.jobId}`,
    overwrite: true,
  });

  const thumbUpload = await cloudinary.uploader.upload(params.thumbnailPath, {
    resource_type: 'image',
    folder: `${env.cloudinaryFolder}/thumbnails`,
    public_id: `thumb_${params.jobId}`,
    overwrite: true,
  });

  return {
    videoUrl: videoUpload.secure_url,
    publicId: videoUpload.public_id,
    thumbnailUrl: thumbUpload.secure_url,
  };
}
