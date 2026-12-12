// The app's entry: the custom elements, then the app itself in <ib-app>.
import { ironbank } from "./ironbank.ts";
import "./ui/elements.ts";
import "./ui/app.ts";

declare const IRONBANK_TEST: boolean;
if (IRONBANK_TEST) Object.assign(globalThis, { ironbank }); // the browser tests reach the engine here; never in the image
