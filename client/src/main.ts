// The start point of the app: the custom elements, then the app itself in
// <ib-app>.
import {tallybound} from './tallybound.ts';
import './ui/elements.ts';
import './ui/app.ts';

declare const TALLYBOUND_TEST: boolean;
// The browser tests get access to the engine here. The image never has this.
if (TALLYBOUND_TEST) Object.assign(globalThis, {tallybound});
