import { createPanelFixture } from "./panel-fixture.js";
window.chrome ||= {};
Object.assign(window.chrome, createPanelFixture(location.hash !== "#setup").chrome);
await import("/sidepanel/panel.js");
