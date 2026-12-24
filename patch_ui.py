p='frontend/src/modules/devices/components/NewRepairDialog.tsx'
s=open(p,encoding='utf-8').read()
s=s.replace("import { compressImage, MAX_PHOTOS, savePhotos } from '@/lib/devicePhotos';",
            "import { compressImage, deviceNumberOf, MAX_PHOTOS, savePhotos } from '@/lib/devicePhotos';",1)
s=s.replace("void savePhotos(d.repair.id, photos).then((r) => {",
            "void savePhotos(deviceNumberOf(d.repair.deviceCode), photos).then((r) => {",1)
open(p,'w',encoding='utf-8').write(s)
print('dialog patched', 'deviceNumberOf(d.repair.deviceCode)' in s)

p='frontend/src/modules/devices/components/DevicePhotos.tsx'
s=open(p,encoding='utf-8').read()
s=s.replace("import { loadPhoto, type PhotoLoad } from '@/lib/devicePhotos';",
            "import { deviceNumberOf, loadPhoto, type PhotoLoad } from '@/lib/devicePhotos';",1)
old="export function DevicePhotos({ repairId, photoCount = 0 }: { repairId: number; photoCount?: number }) {\n  const q = useQuery({ queryKey: ['repair-photos', repairId], queryFn: () => repairsApi.photos(repairId) });"
new=("export function DevicePhotos({ repairId, deviceCode, photoCount = 0 }: { repairId: number; deviceCode: string; photoCount?: number }) {\n"
     "  // read by the device's own number, the same key the save writes with (a row id above 2^53 is not exact in a URL)\n"
     "  const number = deviceNumberOf(deviceCode);\n"
     "  const q = useQuery({ queryKey: ['repair-photos', number], queryFn: () => repairsApi.photosByNumber(number) });")
assert old in s, 'DevicePhotos anchor missing'
s=s.replace(old,new,1)
open(p,'w',encoding='utf-8').write(s)
print('sheet patched', 'photosByNumber' in s)

p='frontend/src/modules/devices/components/RepairDetailsDialog.tsx'
s=open(p,encoding='utf-8').read()
old="<DevicePhotos repairId={d.repair.id} photoCount={d.repair.photoCount} />"
new="<DevicePhotos repairId={d.repair.id} deviceCode={d.repair.deviceCode} photoCount={d.repair.photoCount} />"
assert old in s
s=s.replace(old,new,1)
open(p,'w',encoding='utf-8').write(s)
print('details patched')
