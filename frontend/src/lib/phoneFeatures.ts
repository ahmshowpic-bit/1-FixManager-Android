import { registerPlugin, Capacitor } from '@capacitor/core';
export const phoneAvailable = Capacitor.isNativePlatform();
export const PhoneFeatures = registerPlugin<{
 status(): Promise<{ available: boolean; enabled: boolean; haptics?:boolean; notifications: boolean; reminderSyncedAt?:number; reminderValid?:boolean }>;
 haptic(args:{kind:'notice'|'error'}):Promise<{performed:boolean}>;setHaptics(args:{enabled:boolean}):Promise<void>;
 enroll(args: {pin:string}): Promise<void>; unlock(): Promise<{pin:string}>; disable(): Promise<void>;
 requestNotificationsOnce():Promise<void>;enableNotifications(): Promise<void>; disableNotifications(): Promise<void>; invalidateReminders():Promise<void>; syncRepairReminders(args:{repairs:Array<{id:number;receivedAt:number;revision:string;title:string}>}): Promise<void>;
 setStatusBarTone(args:{color:string;darkIcons:boolean}):Promise<void>;
}>('PhoneFeatures');
