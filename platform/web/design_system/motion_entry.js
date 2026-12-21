// The page's entry for screen motion. index.html loads this as a module script written
// ahead of the application's, and module scripts run in the order they are written:
// the chosen motion is in force, and its row is in the settings panel, before the
// application is asked for. Nothing else imports this file.
import {installScreenMotion} from './motion_setting.js';

installScreenMotion(document);
