import { Activity, Ambulance, Baby, Banknote, Bed, BookOpen, Brush, Building2, CalendarDays, Droplet, Ear, Eye, FileText, FlaskConical, HeartPulse, Pill, Radiation, Scissors, Settings, ShieldCheck, ShoppingCart, Siren, Smile, Stethoscope, Syringe, Users, UsersRound, Utensils, Wallet, Warehouse, WashingMachine, Wrench, BarChart3, Dumbbell, type LucideIcon } from 'lucide-react'

export const ICONS: Record<string, LucideIcon> = {
  patients: Users, frontdesk: CalendarDays, clinical: Stethoscope, emergency: Siren, wards: Bed, theatre: Scissors, icu: HeartPulse, maternity: Baby, vaccination: Syringe, dental: Smile, eye: Eye, ent: Ear, dialysis: Activity, physiotherapy: Dumbbell, laboratory: FlaskConical, radiology: Radiation, bloodbank: Droplet,
  pharmacy: Pill, stores: Warehouse, procurement: ShoppingCart, billing: Banknote, claims: FileText, accounting: BookOpen, hr: UsersRound, payroll: Wallet, ambulance: Ambulance, maintenance: Wrench, laundry: WashingMachine, kitchen: Utensils, housekeeping: Brush, mortuary: Building2, quality: ShieldCheck, reports: BarChart3, admin: Settings,
}
