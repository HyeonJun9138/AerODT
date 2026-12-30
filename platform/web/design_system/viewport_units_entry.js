// The page's entry for the edges of the screen and the viewport units. index.html loads this as its first module script, so
// both are measured before the application draws anything with them. Nothing else imports this file.
import {installScreenEdges} from './screen_edges.js';
import {installViewportUnits} from './viewport_units.js';

installScreenEdges();
installViewportUnits();
