import { appTasks } from '@ohos/hvigor-ohos-plugin';

// Optional per-build SDK prepared by tools/prepare_hnp_sdk.py.
if (process.env.OHCODIUM_SDK_HOME) {
    process.env.DEVECO_SDK_HOME = process.env.OHCODIUM_SDK_HOME;
}

export default {
    system: appTasks,  /* Built-in plugin of Hvigor. It cannot be modified. */
    plugins:[]         /* Custom plugin to extend the functionality of Hvigor. */
}
