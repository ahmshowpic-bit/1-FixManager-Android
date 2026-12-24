p='frontend/src/modules/devices/components/DevicePhotos.tsx'
s=open(p,encoding='utf-8').read()
old="export function DevicePhotos({ repairId, deviceCode, photoCount = 0 }: { repairId: number; deviceCode: string; photoCount?: number }) {"
new="export function DevicePhotos({ deviceCode, photoCount = 0 }: { deviceCode: string; photoCount?: number }) {"
assert old in s
s=s.replace(old,new,1)
open(p,'w',encoding='utf-8').write(s)
p='frontend/src/modules/devices/components/RepairDetailsDialog.tsx'
s=open(p,encoding='utf-8').read()
old="<DevicePhotos repairId={d.repair.id} deviceCode={d.repair.deviceCode} photoCount={d.repair.photoCount} />"
new="<DevicePhotos deviceCode={d.repair.deviceCode} photoCount={d.repair.photoCount} />"
assert old in s
s=s.replace(old,new,1)
open(p,'w',encoding='utf-8').write(s)
print('ok')
