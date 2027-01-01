import { Router } from "express";
import * as controller from "../controllers/notificationSetting.controller.js";
import { authenticate, authorizeRoles } from "../middlewares/auth.middleware.js";

const router = Router();

router.use(authenticate);


router.post("/",authorizeRoles('super-admin'), controller.createSetting);

router.get("/", controller.getSettings);

router.get("/:id", controller.getSetting);

router.patch("/:id", authorizeRoles('super-admin'), controller.updateSetting);
router.delete("/:id", authorizeRoles('super-admin'), controller.deleteSetting);

export default router;