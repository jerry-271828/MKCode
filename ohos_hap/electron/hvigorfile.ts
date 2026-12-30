import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import type { HvigorPlugin } from '@ohos/hvigor';
import { hapTasks } from '@ohos/hvigor-ohos-plugin';

// The SDK packer supports --hnp-path, but some Hvigor versions omit it.
// Run after resource compilation and before the normal HAP signing step.
const desktopResources: HvigorPlugin = {
  pluginId: 'ohcodium.desktop-resources',
  apply(node) {
    node.registerTask({
      name: 'default@DesktopResources',
      dependencies: ['default@PackageHap'],
      postDependencies: ['default@SignHap'],
      run({ modulePath }) {
        execFileSync('python3', [join(modulePath, '..', 'tools', 'package_hap.py')], { stdio: 'inherit' });
      }
    });
  }
};

export default {
  system: hapTasks,
  plugins: [desktopResources]
};
