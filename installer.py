"""Build the per-user Windows Installer package with 64-bit CPython 3.12."""
from pathlib import Path
import os
import msilib as m
from msilib import schema, sequence

os.chdir(Path(__file__).resolve().parent / "build")
assert m.Win64, "Use 64-bit CPython 3.12"
product = "{5F648E92-7B47-44E4-8328-1D61410FCBBB}"
version = "1.3.1"
name = "VBX Live"
exe = Path(name + ".exe")
db = m.init_database("VBX-Live.msi", schema, name, product, version, "VBX")
si = db.GetSummaryInformation(10)
si.SetProperty(m.PID_WORDCOUNT, 10) # compressed, no elevation
si.SetProperty(m.PID_PAGECOUNT, 500)
si.Persist()
def add(table, *rows):
    m.add_data(db, table, list(rows))

add("Property", ("UpgradeCode", "{8D2CA042-4184-4C3D-885B-B8D11795CB09}"),
    ("SecureCustomProperties","INSTALLDIR;VBX_OLD"),
    ("ARPPRODUCTICON", "VBX.exe"), ("ARPNOMODIFY", "1"), ("ARPNOREPAIR","1"),
    ("MSIRESTARTMANAGERCONTROL", "Disable"), ("REBOOT", "ReallySuppress"))
# Per-user major upgrade. Removal is inside the rollback transaction, before
# installing the replacement files, so both versions can share the same shortcuts.
add("Upgrade", ("{8D2CA042-4184-4C3D-885B-B8D11795CB09}", "1.3.0", version, None, 256, None, "VBX_OLD"))
# Uninstall from Windows Settings has no setup wrapper. Recover the chosen path
# before costing, including when a drive other than C: was selected.
add("RegLocator", ("SavedFolder", 1, r"Software\VBX\Live", "InstallDir", 18))
add("AppSearch", ("SAVEDDIR", "SavedFolder"))
add("CustomAction", ("RestoreFolder", 51, "INSTALLDIR", "[SAVEDDIR]"),
    ("PublishFolder", 51, "ARPINSTALLLOCATION", "[INSTALLDIR]"))
add("Icon", ("VBX.exe", m.Binary("vbx.ico")))
add("Directory", ("TARGETDIR", None, "SourceDir"),
    ("LocalAppDataFolder", "TARGETDIR", "."),
    ("LocalPrograms", "LocalAppDataFolder", "Programs"),
    ("INSTALLDIR", "LocalPrograms", "VBXLIVE|VBX Live"),
    ("DesktopFolder", "TARGETDIR", "."), ("ProgramMenuFolder", "TARGETDIR", "."))
add("Feature", ("Main", None, name, "VBX Live for Windows", 1, 1, None, 0))
add("Component", ("Player", "{70ABB30B-19BB-4D33-A489-857D53416965}", "INSTALLDIR", 260, None, "UserKey"))
add("Registry", ("UserKey", 1, r"Software\VBX\Live", "Version", version, "Player"),
    ("FolderKey", 1, r"Software\VBX\Live", "InstallDir", "[INSTALLDIR]", "Player"))
add("FeatureComponents", ("Main", "Player"))
add("File", ("VBXAPP", "Player", "VBXLIVE.EXE|VBX Live.exe", exe.stat().st_size, version+".0", "0", 512, 1))
for key, directory in [("StartMenu", "ProgramMenuFolder"), ("Desktop", "DesktopFolder")]:
    add("Shortcut", (key, directory, "VBXLIVE|VBX Live", "Player", "[#VBXAPP]", None,
                     "Open VBX Live", None, "VBX.exe", 0, 1, "INSTALLDIR"))
actions = set("""FindRelatedProducts AppSearch CostInitialize FileCost CostFinalize InstallValidate InstallInitialize ProcessComponents
UnpublishFeatures RemoveShortcuts RemoveRegistryValues RemoveFiles RemoveFolders InstallFiles CreateShortcuts
WriteRegistryValues RegisterUser RegisterProduct PublishFeatures PublishProduct InstallFinalize""".split())
add("InstallExecuteSequence", *(r for r in sequence.InstallExecuteSequence if r[0] in actions),
    ("RestoreFolder", "Installed AND SAVEDDIR AND NOT INSTALLDIR", 700),
    ("PublishFolder", None, 1050),
    ("RemoveExistingProducts", "VBX_OLD AND NOT Installed", 1510))
add("InstallUISequence", *(r for r in sequence.InstallUISequence if r[0] in {"FindRelatedProducts", "AppSearch", "CostInitialize", "FileCost", "CostFinalize", "ExecuteAction"}),
    ("RestoreFolder", "Installed AND SAVEDDIR AND NOT INSTALLDIR", 700))
cab = m.CAB("VBX.cab")
cab.append(str(exe), str(exe), "VBXAPP")
cab.commit(db)
db.Commit()
del si, db
db = m.OpenDatabase("VBX-Live.msi", m.MSIDBOPEN_READONLY)
for table, count in [("File", 1), ("Shortcut", 2), ("Component", 1), ("InstallExecuteSequence",len(actions)+3),("Media",1),("Icon",1),("Registry",2),("Upgrade",1),("CustomAction",2)]:
    view = db.OpenView("SELECT * FROM "+table)
    view.Execute(None)
    assert sum(1 for _ in iter(view.Fetch, None)) == count, table
    view.Close()
print("Windows Installer database verified.")
