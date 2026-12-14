"""Dry run: price the package, resolve paths, never begin an install transaction."""
import ctypes as c
from pathlib import Path
from os import path

msi=c.windll.msi
msi.MsiSetInternalUI(2,None)
def ok(code,action):
    if code: raise RuntimeError((action,code))
def read(api,*args):
    buf=c.create_unicode_buffer(1024)
    length=c.c_uint(len(buf))
    ok(api(*args,buf,c.byref(length)),api.__name__)
    return buf.value

def check(folder,restore=False):
    h=c.c_uint()
    ok(msi.MsiOpenPackageExW(str(Path(__file__).resolve().parent/"build"/"VBX-Live.msi"),1,c.byref(h)),"Open")
    try:
        if restore:
            ok(msi.MsiSetPropertyW(h,"SAVEDDIR",folder+"\\"),"Saved path")
            ok(msi.MsiDoActionW(h,"RestoreFolder"),"RestoreFolder")
        else:
            ok(msi.MsiSetPropertyW(h,"INSTALLDIR",folder),"Set path")
        for action in ["CostInitialize","FileCost","CostFinalize","PublishFolder"]:
            ok(msi.MsiDoActionW(h,action),action)
        result=read(msi.MsiGetTargetPathW,h,"INSTALLDIR")
        arp=read(msi.MsiGetPropertyW,h,"ARPINSTALLLOCATION")
        record=msi.MsiCreateRecord(0)
        try:
            ok(msi.MsiRecordSetStringW(record,0,"[#VBXAPP]"),"Shortcut")
            target=read(msi.MsiFormatRecordW,h,record)
        finally:
            msi.MsiCloseHandle(record)
        print("Maintenance" if restore else "Selected",result,"ARP",arp,"shortcut",target,flush=True)
        assert path.normcase(path.normpath(result))==path.normcase(folder)
        assert path.normcase(path.normpath(arp))==path.normcase(folder)
        assert path.normcase(target)==path.normcase(path.join(folder,"VBX Live.exe"))
    finally:
        msi.MsiCloseHandle(h)
for drive in ["E","F","D","C"]:
    if path.isdir(drive+":\\"):
        check(drive+r":\My TV\Windows Player\VBX Live")
        check(drive+r":\VBX Live",True)
