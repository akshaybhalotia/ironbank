// The start point of the app: the custom elements, then the app itself in
// <ib-app>.
import {ironbank} from './ironbank.ts';
import './ui/elements.ts';
import './ui/app.ts';

declare const IRONBANK_TEST: boolean;
// The browser tests get access to the engine here. The image never has this.
if (IRONBANK_TEST) Object.assign(globalThis, {ironbank});
