import React, { useState } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "../ui/card";
import { Button } from "../ui/button";
import { Badge } from "../ui/badge";
import { Input } from "../ui/input";
import {
  Sliders,
  Building,
  KeyRound,
  Webhook,
  Shield,
  Bell,
  CheckCircle,
  Copy,
  ExternalLink,
  RefreshCw,
} from "lucide-react";

export const SettingsPage: React.FC = () => {
  const [activeTab, setActiveTab] = useState<"GENERAL" | "API" | "ZONES" | "NOTIFICATIONS">("GENERAL");
  const [businessName, setBusinessName] = useState("Aura Luxe Lagos");
  const [supportEmail, setSupportEmail] = useState("merchant@swiftsend.ng");
  const [rcNumber, setRcNumber] = useState("RC-1849201");
  const [webhookUrl, setWebhookUrl] = useState("https://api.auraluxe.ng/webhooks/swiftsend");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState(false);

  const handleCopy = (text: string, id: string) => {
    navigator.clipboard.writeText(text);
    setCopiedKey(id);
    setTimeout(() => setCopiedKey(null), 2000);
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    setSaveSuccess(true);
    setTimeout(() => setSaveSuccess(false), 2500);
  };

  return (
    <div className="space-y-6 animate-in fade-in-50 duration-300">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-slate-800/80 pb-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-black text-white tracking-tight">
            Platform Settings & Integrations
          </h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Configure merchant business profiles, Lagos dispatch hubs, developer API keys & webhooks
          </p>
        </div>
        {saveSuccess && (
          <Badge variant="emerald" className="gap-1 font-mono text-[10px] animate-in fade-in-50">
            <CheckCircle className="h-3 w-3" />
            <span>Changes Saved Successfully</span>
          </Badge>
        )}
      </div>

      {/* Settings Navigation Tabs (Linear Style) */}
      <div className="flex border-b border-slate-800 gap-2 text-xs font-semibold overflow-x-auto">
        {[
          { id: "GENERAL", label: "Business Profile", icon: Building },
          { id: "API", label: "API Keys & Webhooks", icon: KeyRound },
          { id: "ZONES", label: "Lagos Hub Configuration", icon: Sliders },
          { id: "NOTIFICATIONS", label: "Notification Routing", icon: Bell },
        ].map((tab) => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id as any)}
            className={`flex items-center gap-2 py-3 px-3 border-b-2 transition-colors whitespace-nowrap ${
              activeTab === tab.id
                ? "border-emerald-500 text-emerald-400"
                : "border-transparent text-slate-400 hover:text-slate-200"
            }`}
          >
            <tab.icon className="h-4 w-4" />
            <span>{tab.label}</span>
          </button>
        ))}
      </div>

      {/* Tab 1: General Business Profile */}
      {activeTab === "GENERAL" && (
        <form onSubmit={handleSave} className="max-w-2xl space-y-4">
          <Card className="border-slate-800 bg-slate-900/40">
            <CardHeader className="py-4">
              <CardTitle className="text-xs">Merchant Business Identity</CardTitle>
              <CardDescription>
                Used on delivery bills, customer SMS tracking alerts and Paystack sub-account KYC
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4 pt-0">
              <div className="space-y-1">
                <label className="text-[11px] font-semibold text-slate-300">Business / Brand Name</label>
                <Input
                  type="text"
                  value={businessName}
                  onChange={(e) => setBusinessName(e.target.value)}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Corporate Affairs Commission (CAC / RC No)</label>
                  <Input
                    type="text"
                    value={rcNumber}
                    onChange={(e) => setRcNumber(e.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Support Email</label>
                  <Input
                    type="email"
                    value={supportEmail}
                    onChange={(e) => setSupportEmail(e.target.value)}
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-semibold text-slate-300">Default Lagos Dispatch Hub</label>
                <select className="w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-white focus:outline-none">
                  <option>Yaba Commercial Ave Hub (Mainland)</option>
                  <option>Victoria Island Ademola Hub (Island)</option>
                  <option>Ikeja GRA Alausa Hub (Mainland)</option>
                  <option>Lekki Phase 1 Admiralty Hub (Island)</option>
                </select>
              </div>

              <div className="pt-2 flex justify-end">
                <Button type="submit" variant="emerald" size="sm">
                  Save Business Changes
                </Button>
              </div>
            </CardContent>
          </Card>
        </form>
      )}

      {/* Tab 2: API Keys & Webhooks */}
      {activeTab === "API" && (
        <div className="max-w-3xl space-y-4">
          <Card className="border-slate-800 bg-slate-900/40">
            <CardHeader className="py-4">
              <CardTitle className="text-xs">REST API Keys (Production)</CardTitle>
              <CardDescription>
                Authenticate programmatic delivery quotes, batch requests & wallet withdrawals
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4 pt-0 text-xs">
              <div className="space-y-2">
                <label className="text-[11px] font-semibold text-slate-400">Public Publishable Key</label>
                <div className="flex items-center gap-2">
                  <Input
                    readOnly
                    value="pk_live_swf_994820184910248201"
                    className="font-mono text-xs bg-slate-950 text-slate-300"
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => handleCopy("pk_live_swf_994820184910248201", "pk")}
                  >
                    {copiedKey === "pk" ? "Copied" : "Copy"}
                  </Button>
                </div>
              </div>

              <div className="space-y-2">
                <label className="text-[11px] font-semibold text-slate-400">Secret Private Key</label>
                <div className="flex items-center gap-2">
                  <Input
                    readOnly
                    type="password"
                    value="sk_live_swf_sec_892019482019482019482"
                    className="font-mono text-xs bg-slate-950 text-slate-300"
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => handleCopy("sk_live_swf_sec_892019482019482019482", "sk")}
                  >
                    {copiedKey === "sk" ? "Copied" : "Copy"}
                  </Button>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card className="border-slate-800 bg-slate-900/40">
            <CardHeader className="py-4">
              <CardTitle className="text-xs">Webhook Dispatch Listeners</CardTitle>
              <CardDescription>
                We dispatch HMAC-SHA256 signed JSON payloads for real-time delivery status updates
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4 pt-0 text-xs">
              <div className="space-y-2">
                <label className="text-[11px] font-semibold text-slate-400">Webhook Target Endpoint URL</label>
                <div className="flex items-center gap-2">
                  <Input
                    type="url"
                    value={webhookUrl}
                    onChange={(e) => setWebhookUrl(e.target.value)}
                    className="font-mono text-xs"
                  />
                  <Button variant="emerald" size="sm" onClick={() => alert("Test webhook ping dispatched!")}>
                    Send Test Ping
                  </Button>
                </div>
              </div>
              <div className="text-[11px] text-slate-400">
                Subscribed events: <span className="font-mono text-white">delivery.created, courier.assigned, otp.verified, escrow.released</span>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Tab 3: Lagos Hub Configuration */}
      {activeTab === "ZONES" && (
        <Card className="border-slate-800 bg-slate-900/40 max-w-3xl">
          <CardHeader className="py-4">
            <CardTitle className="text-xs">Active Lagos Operational Hubs</CardTitle>
            <CardDescription>
              Geofenced dispatch zones, Third Mainland Bridge bridge-toll triggers & speed parameters
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 pt-0 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {[
                { name: "Yaba Commercial Corridor", region: "MAINLAND", radius: "5.2 km", riders: "14 online" },
                { name: "Victoria Island Hub", region: "ISLAND", radius: "6.8 km", riders: "22 online" },
                { name: "Ikeja GRA & Alausa Hub", region: "MAINLAND", radius: "8.0 km", riders: "18 online" },
                { name: "Lekki Phase 1 Admiralty", region: "ISLAND", radius: "7.5 km", riders: "16 online" },
              ].map((hub, idx) => (
                <div key={idx} className="p-3 rounded-lg border border-slate-800 bg-slate-950 flex items-center justify-between">
                  <div>
                    <div className="font-bold text-white">{hub.name}</div>
                    <div className="text-[11px] text-slate-400 font-mono">
                      {hub.region} · Coverage {hub.radius}
                    </div>
                  </div>
                  <Badge variant="emerald" className="font-mono text-[10px]">
                    {hub.riders}
                  </Badge>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Tab 4: Notifications */}
      {activeTab === "NOTIFICATIONS" && (
        <Card className="border-slate-800 bg-slate-900/40 max-w-2xl">
          <CardHeader className="py-4">
            <CardTitle className="text-xs">Automated Customer Notification Channels</CardTitle>
            <CardDescription>Configure SMS gateways and WhatsApp OTP dispatches</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 pt-0 text-xs">
            {[
              { title: "SMS Tracking Link to Recipient", desc: "Sent when courier accepts dispatch request", active: true },
              { title: "4-Digit Dropoff OTP Code via SMS", desc: "Sent when courier approaches dropoff radius (<500m)", active: true },
              { title: "Merchant Escrow Release Alert", desc: "Email alert upon successful delivery completion", active: true },
              { title: "Lagos Rush-Hour Traffic Advisory", desc: "Notifies recipient of potential bridge transit delay", active: false },
            ].map((n, idx) => (
              <div key={idx} className="p-3 rounded-lg border border-slate-800 bg-slate-950 flex items-center justify-between">
                <div>
                  <div className="font-bold text-white">{n.title}</div>
                  <div className="text-[11px] text-slate-400">{n.desc}</div>
                </div>
                <input
                  type="checkbox"
                  defaultChecked={n.active}
                  className="h-4 w-4 accent-emerald-500 rounded cursor-pointer"
                />
              </div>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
};
