// The page's entry for the viewport units. index.html loads this as its first module script, so the units
// are measured before the application draws anything with them. Nothing else imports this file.
import {installViewportUnits} from './viewport_units.js';

installViewportUnits();
