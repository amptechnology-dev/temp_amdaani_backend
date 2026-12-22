import multer from 'multer';
import path from 'path';
import { ApiError } from '../utils/responseHandler.js';

const storage = multer.memoryStorage();

export const uploadImage = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowedTypes = /jpeg|jpg|png/;
    const extname = allowedTypes.test(path.extname(file.originalname).toLowerCase());
    const mimetype = allowedTypes.test(file.mimetype);

    if (mimetype && extname) return cb(null, true);
    cb(new ApiError(400, 'Only images are allowed (jpeg, jpg, png).'));
  },
});


export const uploadAudio = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB
  fileFilter: (req, file, cb) => {
    const allowedTypes = /mp3|mp4/;
    const extname = allowedTypes.test(
      path.extname(file.originalname).toLowerCase()
    );
    const mimetype =
      file.mimetype === "audio/mpeg" ||
      file.mimetype === "video/mp4";
    if (mimetype && extname) return cb(null, true);
    cb(
      new ApiError(
        400,
        "Only audio/video files are allowed (mp3, mp4)."
      )
    );
  },
});

export const uploadApk = multer({
  storage,
  limits: { fileSize: 200 * 1024 * 1024 }, // 200MB
  fileFilter: (req, file, cb) => {

    const allowedTypes = /apk/;

    const extname = allowedTypes.test(
      path.extname(file.originalname).toLowerCase()
    );

    const mimetype =
      file.mimetype === "application/vnd.android.package-archive" ||
      file.originalname.toLowerCase().endsWith(".apk");

    if (mimetype && extname) return cb(null, true);

    cb(
      new ApiError(
        400,
        "Only APK files are allowed."
      )
    );
  },
});

export const uploadAdMedia = multer({
  storage,
  limits: { fileSize: 50 * 1024 * 1024 }, // 50MB
  fileFilter: (req, file, cb) => {
    const rules = {
      image: { ext: /^\.(jpe?g|png)$/, mime: /^image\/(jpe?g|png)$/ },
      video: { ext: /^\.(mp4|webm)$/, mime: /^video\/(mp4|webm)$/ },
    };
    const rule = rules[file.fieldname];
    const ext = path.extname(file.originalname).toLowerCase();

    if (rule && rule.ext.test(ext) && rule.mime.test(file.mimetype)) {
      return cb(null, true);
    }
    cb(new ApiError(400, 'Allowed formats: jpg, jpeg, png for image; mp4, webm for video.'));
  },
}).fields([
  { name: 'image', maxCount: 1 },
  { name: 'video', maxCount: 1 },
]);