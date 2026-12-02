"""Make CocoaPods targets not require a signing identity (unsigned CI builds)."""
import sys

p = sys.argv[1]
s = open(p).read()
if "DocuScan unsigned" not in s:
    marker = "flutter_additional_ios_build_settings(target)\n"
    hook = (
        "    # DocuScan unsigned\n"
        "    installer.pods_project.targets.each do |t|\n"
        "      t.build_configurations.each do |c|\n"
        "        c.build_settings['CODE_SIGNING_ALLOWED'] = 'NO'\n"
        "        c.build_settings['CODE_SIGNING_REQUIRED'] = 'NO'\n"
        "        c.build_settings['CODE_SIGN_IDENTITY'] = ''\n"
        "      end\n"
        "    end\n"
    )
    assert marker in s, "post_install marker not found in Podfile"
    s = s.replace(marker, marker + hook, 1)
    open(p, "w").write(s)
