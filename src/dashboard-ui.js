import { ChannelType, PermissionFlagsBits } from 'discord.js';
import {
  BASE_METRICS,
  BUILTIN_WIDGETS,
  calculateCustomMetrics,
  calculateInternalBenchmarks,
  calculateLinearForecast,
  CUSTOM_EVENT_TYPES,
  evaluateAlertRules,
  resolveTimeRange,
} from './dashboard-analytics.js';
import { isAnnouncementChannelCandidate } from './engagement.js';
import {
  AUDIENCE_GOALS,
  audienceGoal,
  audiencePresetQuery,
  audienceQueryParams,
  normalizeAudienceQuery,
} from './audience-query.js';
import { formatDuration } from './presentation.js';

const escapeHtml = (value) => String(value ?? '')
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&#039;');

const csvCell = (value) => {
  const original = String(value ?? '');
  const text = /^[=+\-@]/.test(original) ? `'${original}` : original;
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

const formatDate = (value, fallback = 'Unknown') => value
  ? new Date(value).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })
  : fallback;

const memberAvatar = (member, name) => {
  const avatarUrl = member?.displayAvatarURL?.({ extension: 'webp', size: 64 });
  return avatarUrl
    ? `<img class="memberavatar" src="${escapeHtml(avatarUrl)}" alt="">`
    : `<span class="memberavatar">${escapeHtml(name.slice(0, 2).toUpperCase())}</span>`;
};

const topEntries = (map, limit = 8) => Object.entries(map ?? {})
  .sort(([, a], [, b]) => b - a)
  .slice(0, limit);

const DASHBOARD_MEMBER_LIMIT = 25_000;

function withBase(params, values = {}) {
  const next = new URLSearchParams(params);
  for (const [key, value] of Object.entries(values)) {
    if (value === null || value === undefined || value === '') next.delete(key);
    else next.set(key, value);
  }
  return `/?${next}`;
}

const flattenLegacyStyles = (styles) => styles
  .replace('linear-gradient(145deg,#7777eb,#4b4bc5)', '#52738b')
  .replace(
    'repeating-linear-gradient(to bottom,transparent 0,transparent calc(25% - 1px),#eef1f6 25%)',
    'var(--panel-soft)',
  )
  .replace('linear-gradient(180deg,#7777e9,var(--primary))', 'var(--primary)')
  .replace('linear-gradient(180deg,#40cfc0,#14a998)', '#7892a5');

const STYLES = flattenLegacyStyles(`
:root{color-scheme:light;--bg:#f5f7fb;--panel:#fff;--panel-soft:#f8fafc;--line:#e5e9f2;--line-strong:#d8deea;--muted:#667085;--muted-2:#98a2b3;--text:#172033;--heading:#101828;--primary:#5b5bd6;--primary-dark:#4848b8;--primary-soft:#eeeeff;--cyan:#0e9384;--cyan-soft:#e8f7f4;--danger:#d92d20;--danger-soft:#fff1f0;--warning:#b54708;--warning-soft:#fffaeb;--sidebar:#121728;--sidebar-soft:#1c2338;--sidebar-text:#aeb8cc;--shadow:0 1px 2px #10182808,0 8px 24px #1018280a}*{box-sizing:border-box}html{background:var(--bg)}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.5 Inter,ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased}button,input,select,textarea{font:inherit}button,a,input,select,textarea{outline:none}button:focus-visible,a:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{box-shadow:0 0 0 3px #5b5bd62b;border-color:var(--primary)!important}aside{position:fixed;inset:0 auto 0 0;width:248px;background:var(--sidebar);padding:22px 14px 18px;overflow:auto;display:flex;flex-direction:column;z-index:10}.brand{display:flex;gap:11px;align-items:center;padding:0 8px 22px;color:#fff}.brandmark{position:relative;display:grid;place-items:center;width:38px;height:38px;border-radius:11px;background:linear-gradient(145deg,#7777eb,#4b4bc5);box-shadow:0 8px 22px #05071866;font-size:16px;font-weight:850}.brandmark:after{content:"";position:absolute;inset:7px;border:1px solid #ffffff6b;border-radius:6px}.brandcopy{display:grid;font-size:16px;font-weight:750;line-height:1.15}.brandcopy small{margin-top:4px;color:#77839c;font-size:10px;font-weight:650;letter-spacing:.08em;text-transform:uppercase}.label{margin:14px 10px 7px;color:#68758f;text-transform:uppercase;font-weight:750;font-size:10px;letter-spacing:.13em}.server,.nav{display:flex;align-items:center;gap:10px;min-height:42px;padding:8px 10px;border-radius:9px;color:var(--sidebar-text);text-decoration:none;margin-bottom:3px;font-weight:600;transition:background .15s,color .15s}.server:hover,.nav:hover{color:#fff;background:#ffffff0d}.server.active,.nav.active{color:#fff;background:var(--sidebar-soft);box-shadow:inset 3px 0 var(--primary)}.server img,.fallback{width:29px;height:29px;border-radius:8px}.fallback{display:grid;place-items:center;background:#323b55;color:#fff;font-size:12px;font-weight:800}.navicon{display:grid;place-items:center;width:27px;height:27px;border-radius:7px;background:#ffffff08;color:#919bf2;font-size:11px;font-weight:800}.nav.active .navicon{background:#5b5bd62b;color:#b6b6ff}.sidefooter{margin-top:auto;padding:16px 8px 0;border-top:1px solid #ffffff0d}.sidehealth{display:flex;align-items:center;gap:8px;color:#8995ad;font-size:12px;margin-bottom:12px}.statusdot{width:7px;height:7px;border-radius:50%;background:#12b76a;box-shadow:0 0 0 4px #12b76a1f}.signout{width:100%;background:#ffffff08!important;border-color:#ffffff12!important;color:#aeb8cc!important;text-align:left}main{margin-left:248px;padding:0 36px 44px;max-width:1700px}.top{min-height:128px;display:flex;align-items:center;justify-content:space-between;gap:22px;margin-bottom:0;border-bottom:1px solid var(--line)}.eyebrow{color:var(--primary);font-size:11px;font-weight:800;letter-spacing:.09em;text-transform:uppercase;margin-bottom:5px}.title h1{color:var(--heading);font-size:27px;line-height:1.2;letter-spacing:-.025em;margin:0 0 6px}.title p{margin:0;color:var(--muted)}.topright{display:flex;align-items:center;justify-content:flex-end;gap:12px;flex-wrap:wrap}.datafresh{display:flex;align-items:center;gap:7px;padding:8px 11px;border:1px solid var(--line);border-radius:9px;background:#fff;color:#475467;font-size:12px;font-weight:650;box-shadow:0 1px 2px #10182808}.badge{display:inline-flex;align-items:center;gap:7px;padding:5px 9px;border-radius:99px;background:var(--cyan-soft);color:#08786c;font-size:10px;font-weight:800;text-transform:uppercase;letter-spacing:.05em}.button,.select,.input{min-height:38px;background:#fff;border:1px solid var(--line-strong);color:#344054;padding:8px 12px;border-radius:8px;transition:border .15s,box-shadow .15s,background .15s}.button{display:inline-flex;align-items:center;justify-content:center;text-decoration:none;font-weight:650;cursor:pointer;box-shadow:0 1px 2px #1018280a}.button:hover{background:#f8fafc;border-color:#cdd4e1}.button.primary{border-color:var(--primary);background:var(--primary);color:white}.button.primary:hover{background:var(--primary-dark)}.button.small{min-height:32px;padding:6px 10px;font-size:12px}.button.danger{border-color:#fecdca;color:var(--danger);background:#fff}.button.danger:hover{background:var(--danger-soft)}.cards{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:14px;margin-top:24px}.card,.panel{background:var(--panel);border:1px solid var(--line);border-radius:12px;box-shadow:var(--shadow)}.card{position:relative;padding:17px 18px;overflow:hidden}.card:before{content:"";position:absolute;inset:0 auto 0 0;width:3px;background:#d9ddea}.card:first-child:before{background:var(--primary)}.card span{display:block;color:var(--muted);font-weight:600;font-size:12px}.card strong{display:block;color:var(--heading);font-size:25px;line-height:1.15;letter-spacing:-.02em;margin-top:10px}.card small{display:block;margin-top:7px;color:var(--muted-2);font-size:11px}.metric-top{display:flex;align-items:center;justify-content:space-between;gap:8px}.metric-icon{display:grid!important;place-items:center;width:27px;height:27px;border-radius:7px;background:var(--panel-soft);border:1px solid var(--line);color:var(--primary)!important;font-size:10px!important;font-weight:800!important}.grid{display:grid;grid-template-columns:minmax(0,1.7fr) minmax(300px,.8fr);gap:16px;margin-top:16px}.panel{padding:20px;min-width:0}.panel h2{color:var(--heading);font-size:15px;line-height:1.3;margin:0}.panelhead{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;margin-bottom:18px}.panelhead h2+span,.panelhead div span{display:block;margin-top:4px}.muted{color:var(--muted);font-size:12px}.legend{display:flex;align-items:center;gap:14px;color:var(--muted);font-size:11px}.legenditem{display:flex;align-items:center;gap:6px}.swatch{width:8px;height:8px;border-radius:2px;background:var(--primary)}.swatch.voice{background:#17b6a4}.chart{position:relative;height:228px;display:flex;align-items:stretch;gap:5px;padding:14px 2px 0;border-bottom:1px solid var(--line-strong);background:repeating-linear-gradient(to bottom,transparent 0,transparent calc(25% - 1px),#eef1f6 25%)}.day{position:relative;z-index:1;flex:1;display:flex;align-items:end;gap:2px;min-width:0}.bar{flex:1;min-height:2px;border-radius:3px 3px 0 0;background:linear-gradient(180deg,#7777e9,var(--primary))}.bar.voice{background:linear-gradient(180deg,#40cfc0,#14a998)}.chartlabels{display:flex;justify-content:space-between;color:var(--muted-2);font-size:10px;margin-top:9px}.lists{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px;margin-top:16px}.rank{display:flex;align-items:center;gap:10px;padding:10px 0;border-bottom:1px solid #eef1f5}.rank:last-child{border:0}.num{display:grid;place-items:center;width:23px;height:23px;border-radius:7px;background:#f2f4f7;color:#667085;font-size:10px;font-weight:750}.ranktext{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;color:#344054}.value{color:#101828;font-weight:700;font-variant-numeric:tabular-nums}.presencewrap{display:grid;gap:13px}.presencerow{display:grid;gap:6px}.presencetop{display:flex;justify-content:space-between;gap:8px;font-size:12px}.microbar{height:5px;border-radius:99px;background:#eef1f5;overflow:hidden}.microbar span{display:block;height:100%;border-radius:inherit;background:var(--primary)}.tablepanel{margin-top:16px;overflow:hidden}.tablewrap{overflow-x:auto;margin:0 -20px}table{width:100%;border-collapse:separate;border-spacing:0;min-width:850px}th{position:sticky;top:0;text-align:left;color:#667085;background:#f9fafb;border-top:1px solid var(--line);border-bottom:1px solid var(--line);font-size:10px;text-transform:uppercase;letter-spacing:.075em;padding:10px 16px;font-weight:750}td{padding:13px 16px;border-bottom:1px solid #eef1f5;color:#344054;vertical-align:middle}tbody tr:hover td{background:#fafbfc}.membername{color:#101828;font-weight:700}.memberrow{display:flex;align-items:center;gap:10px}.memberavatar{display:grid;place-items:center;flex:0 0 auto;width:30px;height:30px;border-radius:9px;background:var(--primary-soft);color:var(--primary);font-size:11px;font-weight:800;object-fit:cover}.rolepill,.tag{display:inline-flex;align-items:center;background:#f2f4f7;color:#475467;border:1px solid #eaecf0;border-radius:99px;padding:3px 7px;margin:2px;font-size:10px;font-weight:650}.tag.good{background:#ecfdf3;border-color:#abefc6;color:#067647}.tag.warn{background:var(--warning-soft);border-color:#fedf89;color:var(--warning)}.empty{color:var(--muted);padding:18px}.filters{display:grid;grid-template-columns:repeat(4,minmax(140px,1fr));align-items:end;gap:12px;margin-top:24px}.filteractions{display:flex;align-items:center;gap:8px}.field label{display:block;color:#475467;margin-bottom:6px;font-size:11px;font-weight:650}.field .input,.field .select{width:100%;min-width:0}.pager{display:flex;justify-content:space-between;align-items:center;margin-top:16px}.controlgrid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}.control{margin-bottom:16px}.stack{display:grid;gap:10px}.row{display:flex;align-items:center;gap:9px;flex-wrap:wrap}.row.between{justify-content:space-between}.item{padding:11px 0;border-top:1px solid #eef1f5}.item:first-child{border:0}code{padding:2px 5px;border-radius:5px;background:#f2f4f7;color:#344054;font:12px ui-monospace,SFMono-Regular,Menlo,monospace}.sqlbox{width:100%;min-height:190px;resize:vertical;background:#111827;color:#d7e1f3;border:1px solid #25324b;border-radius:10px;padding:16px;font:13px/1.6 ui-monospace,SFMono-Regular,Menlo,monospace;box-shadow:inset 0 1px 8px #0003}.sqlhelp{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:14px 0}.queryexample{text-align:left;background:#f8fafc;border:1px solid var(--line);color:#475467;border-radius:8px;padding:10px 11px;cursor:pointer;font-size:12px}.queryexample:hover{border-color:#b9c0cf;background:#fff}.notice{color:var(--cyan);min-height:20px}.error{color:var(--danger)}.result{margin-top:16px}.sectiontitle{display:flex;align-items:end;justify-content:space-between;gap:12px;margin:28px 0 12px}.sectiontitle h2{color:var(--heading);font-size:17px;margin:0}.sectiontitle p{margin:3px 0 0;color:var(--muted);font-size:12px}.pagefooter{display:flex;justify-content:space-between;gap:16px;margin-top:28px;padding-top:18px;border-top:1px solid var(--line);color:var(--muted-2);font-size:11px}.mt-10{margin-top:10px}.mt-14{margin-top:14px}@media(max-width:1180px){.cards{grid-template-columns:repeat(3,1fr)}.lists,.grid,.controlgrid{grid-template-columns:1fr}.filters{grid-template-columns:repeat(3,1fr)}}@media(max-width:820px){aside{position:static;width:auto;min-height:auto;padding:14px;display:block}.brand{padding-bottom:12px}.label.servers,.server:not(.active),.sidehealth{display:none}.nav{display:inline-flex;margin-right:3px}.sidefooter{display:inline-block;margin:8px 0 0;padding:0;border:0}.signout{width:auto}.label{margin-top:8px}main{margin:0;padding:0 18px 32px}.top{min-height:118px;align-items:flex-start;padding:24px 0}.topright{justify-content:flex-start}.cards{grid-template-columns:repeat(2,1fr)}.filters{grid-template-columns:repeat(2,1fr)}.sqlhelp{grid-template-columns:1fr}}@media(max-width:520px){main{padding-inline:14px}.top{min-height:auto;padding:22px 0;flex-direction:column}.title h1{font-size:23px}.datafresh{display:none}.cards{grid-template-columns:1fr 1fr;gap:10px}.card{padding:15px}.card strong{font-size:21px}.filters{grid-template-columns:1fr}.filteractions{grid-column:1}.nav{padding:7px}.navicon{display:none}.panel{padding:16px}.tablewrap{margin-inline:-16px}.pagefooter{display:block}.pagefooter span{display:block;margin-top:4px}}
.memberid{display:block}
`);

const KPI_STYLES = `
.metricdelta{margin-top:8px!important;font-size:11px!important;color:var(--muted-2)!important}.metricdelta.up{color:#167565!important}.metricdelta.down{color:#a64237!important}
.dailybrief{margin-bottom:14px}.dailybriefhead{display:flex;align-items:end;justify-content:space-between;gap:16px;margin-bottom:10px}.dailybriefhead h2{margin:0;color:var(--heading);font-size:18px}.dailybriefhead p{margin:3px 0 0;color:var(--muted);font-size:11px}.dailydate{padding:5px 9px;border:1px solid var(--line);border-radius:99px;background:var(--panel);color:var(--muted);font-size:9px;font-weight:750;letter-spacing:.06em;text-transform:uppercase}
.dailygrid{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:10px}.dailycard{min-height:118px;padding:15px;border:1px solid var(--line);border-radius:15px;background:var(--panel);box-shadow:var(--shadow)}.dailycard:first-child{border-color:var(--primary);background:var(--primary);color:#fff}.dailycard span,.dailycard strong,.dailycard small{display:block}.dailycard>span{color:var(--muted);font-size:10px;font-weight:700}.dailycard:first-child>span,.dailycard:first-child small{color:#ffffffb8}.dailycard:first-child .metricdelta{color:#fff!important}.dailycard strong{margin-top:12px;color:var(--heading);font-size:29px;line-height:1;letter-spacing:-.035em}.dailycard:first-child strong{color:#fff}.dailycard small{margin-top:9px;color:var(--muted-2);font-size:9px}
.crisisgrid{display:grid;grid-template-columns:minmax(250px,.72fr) minmax(0,1.35fr) minmax(240px,.68fr);gap:14px}.crisisstatus{display:flex;flex-direction:column;min-height:330px}.statusflag{display:flex;align-items:center;gap:9px;margin:8px 0 18px}.statusflag i{width:10px;height:10px;border-radius:50%;background:#739582;box-shadow:0 0 0 6px #7395821f}.statusflag strong{color:var(--heading);font-size:24px;line-height:1.1;letter-spacing:-.03em}.statusflag.elevated i{background:#aa895c;box-shadow:0 0 0 6px #aa895c1f}.statusflag.urgent i{background:#a95f5f;box-shadow:0 0 0 6px #a95f5f1f}.statuscounts{display:grid;grid-template-columns:repeat(3,1fr);gap:7px}.statuscounts div{padding:10px;border:1px solid var(--line);border-radius:10px;background:var(--panel-soft)}.statuscounts span,.statuscounts strong{display:block}.statuscounts span{color:var(--muted);font-size:8px;text-transform:uppercase;letter-spacing:.06em}.statuscounts strong{margin-top:4px;color:var(--heading);font-size:18px}.statusnote{margin:auto 0 0;padding-top:14px;color:var(--muted);font-size:9px}
.crisisqueue{min-height:330px}.crisislist{display:grid;gap:8px}.crisisitem{display:grid;grid-template-columns:34px minmax(0,1fr) auto;align-items:center;gap:10px;padding:10px;border:1px solid var(--line);border-radius:11px;background:#fff;color:inherit;text-decoration:none}.crisisitem:hover{border-color:#afbdc8}.crisisitem .memberavatar{width:34px;height:34px}.crisisicon{display:grid;place-items:center;width:34px;height:34px;border-radius:10px;background:#fff3ef;color:#a64237;font-size:11px;font-weight:850}.crisiscopy{min-width:0}.crisiscopy strong,.crisiscopy span{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.crisiscopy strong{color:var(--heading);font-size:11px}.crisiscopy span{margin-top:2px;color:var(--muted);font-size:9px}.crisislevel{padding:4px 7px;border-radius:99px;background:#edf2f5;color:#5e7180;font-size:8px;font-weight:800;text-transform:uppercase}.crisislevel.urgent{background:#fff0ed;color:#a64237}.crisislevel.elevated{background:#fff6e8;color:#946226}
.responsekit{min-height:330px}.responsesteps{display:grid;gap:8px}.responsestep{display:grid;grid-template-columns:25px minmax(0,1fr);gap:9px;align-items:start;padding:9px;border:1px solid var(--line);border-radius:10px;background:var(--panel-soft);color:inherit;text-decoration:none}.responsestep:hover{background:#fff}.responsestep b{display:grid;place-items:center;width:25px;height:25px;border-radius:8px;background:var(--sidebar);color:#fff;font-size:9px}.responsestep strong,.responsestep span{display:block}.responsestep strong{color:var(--heading);font-size:10px}.responsestep span{margin-top:2px;color:var(--muted);font-size:8px}
.measurementgrid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-bottom:14px}.measurement{min-height:125px;padding:15px;border:1px solid var(--line);border-radius:15px;background:var(--panel);box-shadow:var(--shadow)}.measurement:nth-child(1),.measurement:nth-child(6){border-top:3px solid var(--primary)}.measurementhead{display:flex;align-items:center;justify-content:space-between;gap:8px;color:var(--muted);font-size:9px;font-weight:700}.measurementhead em{font-style:normal;color:var(--muted-2)}.measurement strong{display:block;margin-top:15px;color:var(--heading);font-size:27px;line-height:1;letter-spacing:-.035em}.measurement small{display:block;margin-top:8px;color:var(--muted);font-size:9px}
.kpivisgrid{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:14px}.kpivisgrid>.panel{grid-column:span 4}.kpivisgrid>.wide{grid-column:span 8}.kpivisgrid>.full{grid-column:span 12}.kpi-chart{height:224px;display:flex;align-items:end;gap:4px;padding-top:14px;border-bottom:1px solid var(--line);background:var(--panel-soft)}.kpi-chartday{display:flex;align-items:end;gap:2px;flex:1;min-width:3px;height:100%}.kpi-chartbar{flex:1;min-height:2px;border-radius:3px 3px 0 0;background:#aebdca}.kpi-chartbar.voice{background:#7892a5}.kpi-chartday:last-child .kpi-chartbar{background:var(--sidebar)}.kpi-chartday:last-child .kpi-chartbar.voice{background:var(--primary)}
.audienceladder{display:grid;gap:15px}.audiencerow{display:grid;grid-template-columns:42px minmax(0,1fr) 48px;align-items:center;gap:9px}.audiencerow span{color:var(--muted);font-size:9px;font-weight:700}.audiencerow strong{color:var(--heading);font-size:12px;text-align:right}.audiencebar{height:13px;border-radius:4px;background:#e1e8ed;overflow:hidden}.audiencebar i{display:block;height:100%;border-radius:inherit;background:var(--primary)}.audiencerow:nth-child(2) .audiencebar i{background:#7892a5}.audiencerow:nth-child(3) .audiencebar i{background:var(--sidebar)}
.retentionchart{display:grid;gap:13px}.retentionrow{display:grid;grid-template-columns:48px minmax(0,1fr) 52px;align-items:center;gap:9px}.retentionrow>span{color:var(--muted);font-size:9px;font-weight:700}.retentionrow>strong{color:var(--heading);font-size:11px;text-align:right}.retentionbar{height:9px;border-radius:99px;background:#e1e8ed;overflow:hidden}.retentionbar i{display:block;height:100%;border-radius:inherit;background:var(--primary)}
.lifecyclebar{display:flex;height:24px;border-radius:8px;overflow:hidden;background:#e1e8ed}.lifecyclebar span{display:block;min-width:0}.lifecyclebar .active{background:#739582}.lifecyclebar .at-risk{background:#aa895c}.lifecyclebar .dormant{background:#718596}.lifecyclebar .churned{background:#9b6b6b}.lifecyclebar .never-activated{background:#aeb9c1}.lifecyclelegend{display:grid;grid-template-columns:repeat(5,1fr);gap:7px;margin-top:14px}.lifecyclelegend div{min-width:0}.lifecyclelegend span,.lifecyclelegend strong{display:block}.lifecyclelegend span{overflow:hidden;color:var(--muted);font-size:8px;text-overflow:ellipsis;white-space:nowrap}.lifecyclelegend strong{margin-top:3px;color:var(--heading);font-size:14px}
.comparisonchart{display:grid;gap:15px}.comparisonrow{display:grid;grid-template-columns:130px minmax(0,1fr) 56px;align-items:center;gap:10px}.comparisonrow>span{color:var(--text);font-size:9px;font-weight:700}.comparisonrow>strong{color:var(--heading);font-size:10px;text-align:right}.comparisonbars{display:grid;gap:4px}.comparisonbar{height:6px;border-radius:99px;background:#e1e8ed;overflow:hidden}.comparisonbar i{display:block;height:100%;border-radius:inherit;background:#aebdca}.comparisonbar.current i{background:var(--primary)}
.qualitygrid{display:grid;grid-template-columns:repeat(2,1fr);gap:8px}.qualitymetric{padding:11px;border:1px solid var(--line);border-radius:11px;background:var(--panel-soft)}.qualitymetric span,.qualitymetric strong{display:block}.qualitymetric span{color:var(--muted);font-size:9px}.qualitymetric strong{margin-top:4px;color:var(--heading);font-size:19px}
.funnel{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:9px}.funnelstep{position:relative;padding:14px;border-radius:10px;background:var(--panel-soft);border:1px solid var(--line)}.funnelstep:not(:last-child):after{content:"";position:absolute;right:-7px;top:50%;width:6px;border-top:1px solid #b7c2ca}.funnelstep strong{display:block;color:var(--heading);font-size:22px;line-height:1.1;margin-top:6px}
.cohortchart{display:grid;gap:10px}.cohortrow{display:grid;grid-template-columns:80px minmax(0,1fr) minmax(0,1fr);align-items:center;gap:8px}.cohortrow>span{color:var(--muted);font-size:9px}.cohortcell{position:relative;height:30px;border-radius:8px;background:#e1e8ed;overflow:hidden}.cohortcell i{display:block;height:100%;background:#7892a5}.cohortcell.retained i{background:var(--primary)}.cohortcell b{position:absolute;inset:0;display:grid;place-items:center;color:var(--heading);font-size:9px;text-shadow:0 1px 2px #fff}.cohorthead{display:grid;grid-template-columns:80px 1fr 1fr;gap:8px;color:var(--muted);font-size:8px;font-weight:750;text-transform:uppercase}
.segmentgrid{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:10px}.segment{position:relative;padding:14px;border-radius:10px;background:#fff;border:1px solid var(--line);box-shadow:0 1px 2px #10182808}.segment:after{content:"";position:absolute;inset:auto 14px 0;height:2px;border-radius:2px;background:#d9ddea}.segment:nth-child(1):after{background:#12b76a}.segment:nth-child(2):after{background:#f79009}.segment:nth-child(3):after{background:#667085}.segment:nth-child(4):after{background:#d92d20}.segment:nth-child(5):after{background:#98a2b3}.engagement-metrics .segment:after,.lifecycle-segments .segment:after{display:none}.segment strong{display:block;color:var(--heading);font-size:22px;margin-top:5px}.lifecycle-label{display:flex;align-items:center;gap:7px}.lifecycle-dot{display:inline-block;width:7px;height:7px;border-radius:50%;background:#96a4ae}.lifecycle-dot.active{background:#739582}.lifecycle-dot.at-risk{background:#aa895c}.lifecycle-dot.dormant{background:#718596}.lifecycle-dot.churned{background:#9b6b6b}.lifecycle-dot.never-activated{background:#9aa6ae}
.alert{padding:11px 13px;border:1px solid #fedf89;background:var(--warning-soft);border-radius:8px;color:var(--warning);margin-bottom:8px;font-size:12px}.healthy{padding:11px 13px;border:1px solid #abefc6;background:#ecfdf3;border-radius:8px;color:#067647;font-size:12px}.definition{display:grid;grid-template-columns:repeat(4,1fr);gap:11px}.definition .field .input{width:100%;min-width:0}.kpitables{display:grid;grid-template-columns:minmax(0,1.35fr) minmax(300px,1fr);gap:16px;margin-top:16px}.kpitables table{min-width:620px}
@media(max-width:1180px){.dailygrid{grid-template-columns:repeat(3,1fr)}.crisisgrid{grid-template-columns:1fr 1fr}.responsekit{grid-column:1/-1}.measurementgrid{grid-template-columns:repeat(3,1fr)}.kpivisgrid>.panel{grid-column:span 6}.kpivisgrid>.wide,.kpivisgrid>.full{grid-column:span 12}.segmentgrid{grid-template-columns:repeat(3,1fr)}.kpitables{grid-template-columns:1fr}.definition{grid-template-columns:repeat(2,1fr)}}
@media(max-width:760px){.dailygrid,.measurementgrid{grid-template-columns:repeat(2,1fr)}.crisisgrid{grid-template-columns:1fr}.responsekit{grid-column:auto}.kpivisgrid>.panel,.kpivisgrid>.wide,.kpivisgrid>.full{grid-column:span 12}.lifecyclelegend{grid-template-columns:repeat(3,1fr)}.funnel{grid-template-columns:repeat(2,1fr)}.funnelstep:after{display:none}.cohortrow,.cohorthead{grid-template-columns:70px 1fr 1fr}.segmentgrid,.definition{grid-template-columns:repeat(2,1fr)}}
@media(max-width:440px){.dailybriefhead{align-items:start;flex-direction:column}.dailygrid,.measurementgrid,.segmentgrid{grid-template-columns:1fr 1fr}.comparisonrow{grid-template-columns:90px minmax(0,1fr) 48px}.funnel{grid-template-columns:1fr}.cohortrow,.cohorthead{grid-template-columns:62px 1fr 1fr}}
`;

const COMMAND_STYLES = `
:root{
  --bg:#eef2f5;
  --panel:#f9fbfc;
  --panel-soft:#f1f5f7;
  --line:#d9e1e7;
  --line-strong:#c5d0d9;
  --muted:#667887;
  --muted-2:#8d9ba7;
  --text:#293b49;
  --heading:#152a3a;
  --primary:#52738b;
  --primary-dark:#3b5b72;
  --primary-soft:#e4edf3;
  --pink:#6f899d;
  --peach:#8ba1b2;
  --cyan:#477985;
  --cyan-soft:#e5eff1;
  --sidebar:#172b3b;
  --sidebar-soft:#263f52;
  --sidebar-text:#a8bac8;
  --shadow:0 2px 5px #1930430a,0 14px 34px #1930430d;
}
html{scroll-behavior:smooth}
body{background:var(--bg)}
.skiplink{position:fixed;left:178px;top:-60px;z-index:100;background:#fff;color:var(--heading);padding:10px 14px;border-radius:9px;box-shadow:var(--shadow)}
.skiplink:focus{top:12px}
.rail{
  position:fixed;
  inset:0 auto 0 0;
  width:164px;
  padding:18px 12px 14px;
  background:var(--sidebar);
  display:flex;
  flex-direction:column;
  align-items:stretch;
  overflow-y:auto;
  z-index:20;
}
.railbrand{display:flex;align-items:center;margin:0 8px 6px;padding:8px 0 18px;border-bottom:1px solid #ffffff12;color:#fff;text-decoration:none}
.railbrandcopy{display:grid;min-width:0;line-height:1.05}
.railbrandcopy strong{font-size:15px;letter-spacing:-.01em}
.railbrandcopy span{margin-top:5px;color:#7f96a8;font-size:8px;font-weight:750;letter-spacing:.12em;text-transform:uppercase}
.railsection{margin:16px 10px 7px;color:#748b9d;text-align:left;font-size:8px;font-weight:800;letter-spacing:.16em;text-transform:uppercase}
.railnav{display:grid;gap:4px}
.rail .nav{
  position:relative;
  min-height:48px;
  margin:0;
  padding:6px 8px;
  border-radius:12px;
  display:grid;
  grid-template-columns:34px minmax(0,1fr);
  align-items:center;
  gap:9px;
  color:var(--sidebar-text);
  text-align:left;
  font-size:11px;
  line-height:1.2;
  font-weight:650;
  transition:background .16s,color .16s,transform .16s;
}
.rail .nav:hover{background:#ffffff0d;color:#fff;transform:translateX(2px)}
.rail .nav.active{background:#edf3f7;color:#172b3b;box-shadow:0 9px 24px #07162238}
.rail .navicon{display:grid;place-items:center;width:34px;height:34px;border-radius:10px;background:#ffffff08;color:#a5aec1}
.rail .nav:hover .navicon{background:#ffffff10;color:#fff}
.rail .nav.active .navicon{background:var(--primary-soft);color:var(--primary-dark)}
.navsvg{display:block;width:21px;height:21px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.rail .nav.secondary{min-height:44px}
.rail .nav.secondary .navicon{width:31px;height:31px}
.rail .nav.secondary .navsvg{width:18px;height:18px}
.railfoot{margin-top:auto;display:grid;gap:10px;padding:15px 5px 0;border-top:1px solid #ffffff0d}
.railhealth{display:flex;align-items:center;justify-content:flex-start;gap:9px;padding:0 8px;color:#7f8aa0;font-size:9px;font-weight:650}
.rail .signout{width:100%;min-height:34px;padding:7px 10px;border:0!important;background:#ffffff0a!important;text-align:left;font-size:9px;color:#858da2!important}
.rail .signout:hover{background:#ffffff10!important;color:#fff!important}
.workspace{min-height:100vh;margin-left:164px}
.topbar{
  position:sticky;
  top:0;
  z-index:15;
  height:145px;
  min-height:145px;
  padding:18px 30px;
  display:grid;
  grid-template-columns:minmax(270px,.55fr) minmax(620px,1.45fr);
  align-items:start;
  gap:28px;
  background:#eef2f5f2;
  border-bottom:1px solid var(--line);
  backdrop-filter:blur(14px);
}
.pageheading{min-width:0;max-width:380px;height:108px;display:grid;grid-template-rows:14px 30px 38px;align-content:start;overflow:hidden}
.pageheading .eyebrow{height:14px;margin:0;color:var(--muted);font-size:9px;line-height:14px}
.pageheading h1{height:30px;margin:0;color:var(--heading);font-size:25px;line-height:30px;letter-spacing:-.035em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pageheading>.muted{display:-webkit-box;max-width:360px;height:38px;margin-top:5px;overflow:hidden;font-size:12px;line-height:19px;-webkit-box-orient:vertical;-webkit-line-clamp:2}
.headercontrols{min-width:0;height:108px;display:grid;grid-template-rows:40px 57px;gap:11px;justify-items:end}
.utilityrow,.actionrow{width:100%;display:flex;align-items:center;justify-content:flex-end;gap:9px;min-width:0}
.utilityrow{height:40px}
.actionrow{height:57px;align-items:flex-end}
.actionrow:empty{visibility:hidden;pointer-events:none}
.serverpicker{display:flex;align-items:center;gap:8px;min-width:205px;min-height:40px;padding:4px 9px 4px 5px;border:1px solid var(--line);border-radius:10px;background:#fff}
.serverpicker img,.serverpicker .fallback{width:27px;height:27px;border-radius:8px}
.serverpicker .select{width:100%;min-height:28px;padding:3px 22px 3px 4px;border:0;box-shadow:none;background-color:transparent;font-size:11px;font-weight:700}
.globalsearch{position:relative}
.globalsearch:before{content:"⌕";position:absolute;left:10px;top:7px;color:var(--muted);font-size:15px}
.globalsearch .input{width:220px;min-height:40px;padding-left:30px;background:#ffffffb8}
.livepill{display:inline-flex;align-items:center;gap:7px;min-height:40px;padding:8px 11px;border-radius:9px;background:#fff;border:1px solid var(--line);font-size:10px;font-weight:700;color:#55545a;white-space:nowrap}
.actionrow .datecontrols{width:100%}
.headercontrols .button,.headercontrols .datecontrols .input,.headercontrols .datecontrols .select{min-height:40px}
.headercontrols .button{padding-inline:12px;white-space:nowrap}
.content{max-width:1580px;margin:0 auto;padding:24px 30px 38px}
.content [id]{scroll-margin-top:170px}
.button,.select,.input{border-color:var(--line-strong);border-radius:9px}
.button{box-shadow:none}
.button:hover{background:#fff;border-color:#aebdca}
.button.primary{border-color:var(--sidebar);background:var(--sidebar);color:#fff}
.button.primary:hover{background:#1b2131}
.panel,.card{border-color:var(--line);border-radius:16px;box-shadow:var(--shadow)}
.panel{padding:18px;background:var(--panel)}
.panelhead{margin-bottom:14px}
.panel h2{font-size:14px}
.panelmenu{color:var(--muted);font-weight:800;letter-spacing:.12em}
.commandgrid{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:14px}
.metric-hero{grid-column:span 4;min-height:258px;padding:20px;border:0;border-radius:18px;background:var(--primary);color:#fff;box-shadow:0 18px 34px #29495f24}
.metric-hero .panelhead h2,.metric-hero .muted,.metric-hero .metricdelta{color:#fff!important}
.metric-hero .muted{opacity:.75}
.hero-value{display:block;margin:20px 0 10px;font-size:38px;line-height:1;font-weight:760;letter-spacing:-.045em}
.hero-spark{height:58px;display:flex;align-items:end;gap:4px;margin:5px 0 15px;border-bottom:1px solid #ffffff42}
.hero-spark span{flex:1;min-height:3px;border-radius:5px 5px 0 0;background:#ffffff62}
.hero-spark span:last-child{background:#fff}
.hero-stats{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}
.hero-stats div{border-left:1px solid #ffffff3c;padding-left:10px}
.hero-stats div:first-child{border:0;padding-left:0}
.hero-stats span{display:block;color:#ffffffb0;font-size:9px;text-transform:uppercase;letter-spacing:.07em}
.hero-stats strong{display:block;margin-top:4px;font-size:14px}
.herotrack{height:7px;margin:24px 0 20px;border-radius:99px;background:#ffffff38;overflow:hidden}
.herotrack span{display:block;height:100%;border-radius:inherit;background:#fff}
.activation-card{grid-column:span 5;min-height:258px;display:grid;grid-template-columns:minmax(0,1fr) 150px;align-items:center;gap:16px}
.activation-copy .hero-value{color:var(--heading);font-size:34px;margin:15px 0 7px}
.ring{
  --progress:0;
  width:142px;
  aspect-ratio:1;
  padding:13px;
  border-radius:50%;
  background:var(--primary);
}
.ringinner{width:100%;height:100%;display:grid;place-items:center;align-content:center;border-radius:50%;background:var(--panel)}
.ringinner strong{color:var(--heading);font-size:22px}
.ringinner span{color:var(--muted);font-size:9px;text-transform:uppercase}
.minifunnel{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:18px}
.minifunnel div{padding:9px;border-radius:10px;background:var(--panel-soft)}
.minifunnel span{display:block;color:var(--muted);font-size:9px}
.minifunnel strong{display:block;color:var(--heading);font-size:15px;margin-top:2px}
.snapshotstack{grid-column:span 3;display:grid;gap:14px}
.minicard{min-height:122px;padding:16px;background:var(--panel);border:1px solid var(--line);border-radius:16px;box-shadow:var(--shadow)}
.minicardhead{display:flex;align-items:center;justify-content:space-between;gap:8px;color:var(--muted);font-size:10px;font-weight:650}
.minicardhead a{color:var(--heading);text-decoration:none;font-weight:750}
.minicard strong{display:block;color:var(--heading);font-size:25px;line-height:1;margin-top:12px}
.progress{height:7px;margin-top:13px;border-radius:99px;background:#dfe7ed;overflow:hidden}
.progress span{display:block;height:100%;border-radius:inherit;background:var(--primary)}
.microcopy{display:block;margin-top:8px;color:var(--muted);font-size:10px}
.dashboardgrid{display:grid;grid-template-columns:minmax(0,1.7fr) minmax(290px,.65fr);gap:14px;margin-top:14px}
.activitypanel{min-height:300px}
.chart{height:215px;padding-top:10px;background:var(--panel-soft)}
.bar{background:#aebdca}.bar.voice{background:#7892a5}.day:last-child .bar{background:var(--sidebar)}.day:last-child .bar.voice{background:var(--primary)}
.insightqueue{display:grid;gap:8px}
.insight{
  display:grid;
  grid-template-columns:32px minmax(0,1fr) auto;
  align-items:center;
  gap:10px;
  padding:10px;
  border:1px solid var(--line);
  border-radius:11px;
  background:#fff;
  color:inherit;
  text-decoration:none;
}
.insight:hover{border-color:#c9c3bc}
.insighticon{display:grid;place-items:center;width:32px;height:32px;border-radius:10px;background:var(--primary-soft);color:var(--primary);font-size:11px;font-weight:800}
.insighttext strong,.insighttext span{display:block}
.insighttext strong{color:var(--heading);font-size:11px}
.insighttext span{color:var(--muted);font-size:9px}
.insightvalue{color:var(--heading);font-size:13px;font-weight:750}
.explorergrid{display:grid;grid-template-columns:minmax(0,1.6fr) minmax(270px,.65fr);gap:14px;margin-top:14px}
.tabs{display:flex;align-items:center;gap:4px;border-bottom:1px solid var(--line);margin:-4px 0 8px}
.tab{padding:8px 10px;border:0;border-bottom:2px solid transparent;background:transparent;color:var(--muted);cursor:pointer;font-size:10px;font-weight:700}
.tab.active{border-color:var(--sidebar);color:var(--heading)}
.tabpane[hidden]{display:none}
.rank{padding:8px 0}
.rank .muted{font-size:10px}
.num{background:#e6edf2}
.memberavatar{background:var(--primary-soft);color:var(--primary)}
.presencewrap{gap:11px}
.microbar{background:#dfe7ed}.microbar span{background:var(--primary)}
.viewtabs{display:flex;gap:4px;overflow-x:auto;margin-bottom:14px;padding:4px;background:#e1e8ed;border-radius:11px}
.viewtabs a{flex:0 0 auto;padding:7px 10px;border-radius:8px;color:#657785;text-decoration:none;font-size:10px;font-weight:700}
.viewtabs a:hover,.viewtabs a.active{background:#fff;color:var(--heading);box-shadow:0 1px 3px #28231e10}
.kpihero{margin-top:0}.kpihero .card{padding:15px}.kpihero .card:before{display:none}.kpihero .card:first-child{background:var(--primary);border:0}.kpihero .card:first-child span,.kpihero .card:first-child strong{color:#fff!important}
.segment{background:var(--panel);border-color:var(--line);border-radius:13px}
.lifecycle-segments .segment:after{display:none}
.lifecycle-label{display:flex;align-items:center;gap:7px}
.lifecycle-dot{display:inline-block;width:7px;height:7px;border-radius:50%;background:#96a4ae}
.lifecycle-dot.active{background:#739582}
.lifecycle-dot.at-risk{background:#aa895c}
.lifecycle-dot.dormant{background:#718596}
.lifecycle-dot.churned{background:#9b6b6b}
.lifecycle-dot.never-activated{background:#9aa6ae}
.funnelstep{background:var(--panel-soft);border-color:var(--line)}
.funnelstep:not(:last-child):after{border-color:#bdb6af}
.alert{border-color:#ffd4c7;background:#fff3ef;color:#a64237}.healthy{border-color:#c8e6dd;background:#effaf6;color:#167565}
.filters{margin-top:0;padding:14px;grid-template-columns:repeat(4,minmax(130px,1fr));background:#e3eaf0}
.filteractions{align-self:end}
.tablepanel{margin-top:14px}
.tablewrap{margin:0 -18px}
th{background:#e9eff3;border-color:var(--line);color:#657785}
td{padding:11px 14px;border-color:#e2e9ee}
tbody tr:hover td{background:#fff}
.rolepill,.tag{background:#e8eef2;border-color:#d8e1e7}
.sectiontitle{margin:23px 0 10px}
.daily-report-row{align-items:flex-start;flex-wrap:nowrap}
.daily-report-copy{display:grid;gap:3px;min-width:0}
.daily-report-copy>strong,.daily-report-copy>.muted{display:block}
.daily-report-row>.tag{flex:0 0 auto}
.emerging-list{display:grid;gap:10px}
.emerging-topic-card{display:grid;gap:12px;padding:15px;border:1px solid var(--line);border-radius:13px;background:#fff}
.emerging-topic-card:first-child{border-top:1px solid var(--line)}
.emerging-topic-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px}
.emerging-topic-title{margin:0;color:var(--heading);font-size:16px;line-height:1.25;letter-spacing:-.01em;text-transform:capitalize}
.emerging-topic-meta{display:flex;align-items:center;flex-wrap:wrap;gap:5px 12px;margin-top:5px;color:var(--muted);font-size:11px}
.emerging-topic-meta span{display:inline-flex;align-items:center;gap:5px}
.emerging-topic-meta span:not(:first-child):before{content:"";width:3px;height:3px;border-radius:50%;background:#9aaab6}
.emerging-topic-confidence{flex:0 0 auto;margin:0}
.emerging-topic-keywords{display:flex;align-items:center;flex-wrap:wrap;gap:6px}
.emerging-topic-keywords>strong{margin-right:2px;color:var(--muted);font-size:10px;text-transform:uppercase;letter-spacing:.07em}
.emerging-topic-keyword{display:inline-flex;padding:4px 8px;border:1px solid #d7e1e8;border-radius:99px;background:var(--panel-soft);color:#526674;font-size:10px;font-weight:650}
.controlgrid{gap:14px}
.pagefooter{margin-top:24px;padding-top:14px;border-color:var(--line)}
.memberid{display:block}
@media(max-width:1180px){
  .topbar{grid-template-columns:minmax(230px,.55fr) minmax(0,1.45fr);gap:20px}
  .globalsearch .input{width:180px}
  .metric-hero,.activation-card{grid-column:span 6}
  .snapshotstack{grid-column:span 12;grid-template-columns:1fr 1fr}
  .dashboardgrid,.explorergrid{grid-template-columns:1fr}
  .filters{grid-template-columns:repeat(3,1fr)}
}
@media(max-width:1080px){
  .topbar{height:190px;min-height:190px;grid-template-columns:minmax(240px,1fr) auto;grid-template-rows:86px 57px;grid-template-areas:"title utility" "actions actions";gap:11px 20px}
  .pageheading{grid-area:title}
  .headercontrols{display:contents}
  .utilityrow{grid-area:utility}
  .actionrow{grid-area:actions}
  .content [id]{scroll-margin-top:215px}
}
@media(max-width:820px){
  .rail{position:sticky;top:0;width:100%;height:auto;padding:8px 12px;display:flex;flex-direction:row;overflow-x:auto}
  .railbrand{display:none}
  .railsection,.railhealth,.rail .nav.secondary{display:none}
  .railnav{display:flex;gap:4px}
  .rail .nav{min-width:62px;min-height:46px;padding:4px;grid-template-columns:1fr;place-items:center;gap:2px;text-align:center;font-size:8px}
  .rail .nav:hover{transform:none}
  .rail .navicon{width:25px;height:25px;background:transparent}
  .rail .nav.active .navicon{background:transparent}
  .rail .navsvg{width:19px;height:19px}
  .railfoot{margin:0 0 0 auto;padding:0;display:block}
  .workspace{margin-left:0}
  .topbar{position:static;height:auto;min-height:auto;padding:16px 18px;display:grid;grid-template-columns:1fr;grid-template-rows:auto;grid-template-areas:none;align-items:start;gap:14px}
  .pageheading{height:87px}
  .pageheading,.utilityrow,.actionrow{grid-area:auto}
  .headercontrols{height:auto;display:grid;grid-template-rows:auto;justify-items:start}
  .utilityrow,.actionrow{height:auto;justify-content:flex-start}
  .actionrow:empty{display:none}
  .globalsearch{display:none}
  .content{padding:18px}
  .content [id]{scroll-margin-top:18px}
  .metric-hero,.activation-card{grid-column:span 12}
  .activation-card{grid-template-columns:1fr 130px}
  .snapshotstack{grid-template-columns:1fr 1fr}
  .filters{grid-template-columns:repeat(2,1fr)}
}
@media(max-width:540px){
  .topbar{display:grid}.serverpicker{min-width:0;max-width:100%;flex:1}.topbar .row{width:100%}
  .utilityrow{flex-wrap:wrap}.livepill{flex:0 0 auto}
  .content{padding:14px}
  .commandgrid{gap:10px}
  .snapshotstack{grid-template-columns:1fr}
  .activation-card{display:block}.ring{width:125px;margin:16px auto 0}
  .hero-value{font-size:33px}
  .dashboardgrid,.explorergrid{gap:10px}
  .panel{padding:15px}.tablewrap{margin-inline:-15px}
  .filters{grid-template-columns:1fr}
  .filteractions{grid-column:auto}
  .kpihero,.segmentgrid{grid-template-columns:1fr 1fr}
  .emerging-topic-head{display:grid;gap:10px}
  .emerging-topic-confidence{justify-self:start}
  .pagefooter{display:block}
}
`;

const AGENT_STYLES = `
.agentlayout{display:grid;grid-template-columns:minmax(0,1.55fr) minmax(280px,.55fr);gap:14px}
.agentchat{min-height:620px;display:flex;flex-direction:column}
.agentmessages{flex:1;min-height:390px;max-height:620px;overflow:auto;padding:12px;border:1px solid var(--line);border-radius:13px;background:#f5f2ee}
.agentempty{display:grid;place-items:center;min-height:330px;color:var(--muted);text-align:center}
.agentempty strong{display:block;color:var(--heading);font-size:16px;margin-bottom:4px}
.agentmessage{max-width:min(84%,760px);margin:8px 0;padding:11px 13px;border:1px solid var(--line);border-radius:13px;background:#fff;white-space:pre-wrap;overflow-wrap:anywhere}
.agentmessage.user{margin-left:auto;border-color:#c8d6e0;background:var(--primary-soft)}
.agentmessage.assistant{margin-right:auto}
.agentmessage.error{border-color:#fecdca;background:#fff1f0;color:var(--danger)}
.agentcomposer{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:9px;margin-top:12px}
.agentcomposer textarea{width:100%;min-height:76px;max-height:180px;resize:vertical;padding:11px;border:1px solid var(--line-strong);border-radius:11px;background:#fff;color:var(--text)}
.agentactions{display:grid;align-content:end;gap:7px}
.agentactions .button{min-width:100px}
.agentfacts{display:grid;gap:9px}
.agentfact{padding:10px;border:1px solid var(--line);border-radius:11px;background:#fff}
.agentfact strong,.agentfact span{display:block}
.agentfact strong{color:var(--heading);font-size:11px}
.agentfact span{margin-top:3px;color:var(--muted);font-size:10px}
@media(max-width:960px){.agentlayout{grid-template-columns:1fr}.agentchat{min-height:540px}}
@media(max-width:540px){.agentcomposer{grid-template-columns:1fr}.agentactions{grid-template-columns:1fr 1fr}.agentactions .button{min-width:0}.agentmessage{max-width:94%}}
`;

const ANALYTICS_STYLES = `
[data-tooltip]{cursor:help}
.chart .day{text-decoration:none}
.bar[data-tooltip],.hero-spark span[data-tooltip],.microbar[data-tooltip] span{
  transition:filter .14s,transform .14s,opacity .14s;
  transform-origin:bottom;
}
.bar[data-tooltip]:hover,.bar[data-tooltip]:focus-visible,
.hero-spark span[data-tooltip]:hover,.hero-spark span[data-tooltip]:focus-visible{
  filter:saturate(1.25) brightness(.92);
  transform:scaleX(1.16);
  z-index:3;
}
.pb-tooltip{
  position:fixed;
  z-index:1000;
  max-width:280px;
  pointer-events:none;
  opacity:0;
  transform:translate(-50%,-8px);
  padding:8px 10px;
  border:1px solid #30384c;
  border-radius:9px;
  background:#111827f5;
  color:#fff;
  box-shadow:0 12px 30px #0b102044;
  font-size:11px;
  line-height:1.4;
  white-space:pre-line;
  transition:opacity .1s,transform .1s;
}
.pb-tooltip.visible{opacity:1;transform:translate(-50%,-13px)}
.datecontrols{display:flex;align-items:end;justify-content:flex-end;gap:8px;flex-wrap:nowrap;min-width:0}
.datecontrols .field label{font-size:9px;margin-bottom:3px}
.datecontrols .field{min-width:0}
.datecontrols .range-preset{flex:0 1 118px;min-width:96px}
.datecontrols .range-date{flex:1 1 140px;min-width:116px;max-width:165px}
.datecontrols .input,.datecontrols .select{width:100%;padding:6px 9px;font-size:10px}
.boardtabs{display:flex;align-items:center;gap:6px;overflow-x:auto;margin-bottom:14px}
.boardtabs a{flex:0 0 auto;padding:7px 11px;border:1px solid var(--line);border-radius:9px;background:#fff;color:var(--muted);text-decoration:none;font-size:10px;font-weight:700}
.boardtabs a.active{border-color:var(--sidebar);background:var(--sidebar);color:#fff}
.boardgrid{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:14px}
.boardwidget{grid-column:span 3;min-width:0}
.boardwidget.size-medium{grid-column:span 6}
.boardwidget.size-wide{grid-column:span 12}
.boardmetric{min-height:150px;display:flex;flex-direction:column;justify-content:space-between}
.boardmetric strong{display:block;color:var(--heading);font-size:30px;letter-spacing:-.04em}
.forecastchart{height:180px;display:flex;align-items:end;gap:3px;padding-top:12px;border-bottom:1px solid var(--line)}
.forecastbar{flex:1;min-width:2px;border-radius:3px 3px 0 0;background:#aebdca}
.forecastbar.future{background:var(--primary)}
.builderlist{display:grid;gap:7px}
.builderrow{display:grid;grid-template-columns:auto minmax(160px,1fr) 110px auto;align-items:center;gap:8px;padding:8px;border:1px solid var(--line);border-radius:10px;background:#fff}
.builderrow .drag{color:var(--muted);font-weight:800}
.builderrow button{min-width:32px}
.settingsnav{position:sticky;top:92px;z-index:9}
.forecastnote{padding:9px 11px;border-radius:9px;background:#f4f1ed;color:var(--muted);font-size:10px}
.filterbar{display:grid;grid-template-columns:repeat(5,minmax(130px,1fr));gap:9px;align-items:end;margin-bottom:14px}
.drillgrid{display:grid;grid-template-columns:minmax(0,1.4fr) minmax(280px,.7fr);gap:14px}
@media(max-width:1180px){
  .boardwidget,.boardwidget.size-medium{grid-column:span 6}
  .filterbar{grid-template-columns:repeat(3,1fr)}
  .datecontrols{gap:6px}
  .datecontrols .range-date{min-width:108px}
}
@media(max-width:820px){
  .boardwidget,.boardwidget.size-medium,.boardwidget.size-wide{grid-column:span 12}
  .drillgrid{grid-template-columns:1fr}
  .filterbar{grid-template-columns:repeat(2,1fr)}
  .settingsnav{position:static}
  .datecontrols{justify-content:flex-start;flex-wrap:wrap}
}
@media(max-width:540px){
  .filterbar{grid-template-columns:1fr}
  .builderrow{grid-template-columns:auto 1fr}
  .builderrow .select,.builderrow .row{grid-column:2}
}
@media print{
  .rail,.topbar,.pagefooter,.boardtabs,.button,.datecontrols{display:none!important}
  .workspace{margin:0}.content{max-width:none;padding:0}
  .boardgrid{display:grid}.boardwidget{break-inside:avoid}
  body{background:#fff}.panel,.card{box-shadow:none}
}
`;

const MEMBER_STYLES = `
.memberlink{color:inherit;text-decoration:none}.memberlink:hover .membername{color:var(--primary)}
.profilehero{display:flex;align-items:center;justify-content:space-between;gap:20px;margin-bottom:14px}
.profileidentity{display:flex;align-items:center;gap:15px;min-width:0}
.profileidentity .memberavatar{width:58px;height:58px;border-radius:15px;font-size:17px}
.profileidentity h2{font-size:22px;margin:0 0 2px}
.profileidentity p{margin:0;color:var(--muted)}
.profiletags{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}
.profilefacts{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-top:14px}
.profilefact{padding:13px;border:1px solid var(--line);border-radius:11px;background:var(--panel-soft)}
.profilefact span,.profilefact strong{display:block}.profilefact span{color:var(--muted);font-size:10px}.profilefact strong{margin-top:4px;color:var(--heading);font-size:13px}
.membermetrics{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:10px;margin-bottom:14px}
.membermetric{padding:15px;border:1px solid var(--line);border-radius:13px;background:var(--panel)}
.membermetric span,.membermetric strong,.membermetric small{display:block}
.membermetric span{color:var(--muted);font-size:10px;font-weight:650}
.membermetric strong{margin-top:8px;color:var(--heading);font-size:23px;line-height:1}
.membermetric small{margin-top:7px;color:var(--muted-2);font-size:9px}
.memberdetailgrid{display:grid;grid-template-columns:minmax(0,1.55fr) minmax(300px,.75fr);gap:14px;margin-top:14px}
.memberchart{height:190px;display:flex;align-items:end;gap:3px;padding-top:12px;border-bottom:1px solid var(--line);overflow:hidden}
.memberday{display:flex;align-items:end;gap:1px;flex:1;min-width:2px;height:100%}
.memberday span{flex:1;min-height:2px;border-radius:2px 2px 0 0;background:var(--primary)}
.memberday span.voice{background:#7892a5}
.hourchart{height:150px;display:grid;grid-template-columns:repeat(24,minmax(3px,1fr));align-items:end;gap:3px;border-bottom:1px solid var(--line)}
.hourbar{min-height:3px;border-radius:3px 3px 0 0;background:#aebdca}.hourbar.peak{background:var(--primary)}
.hourlabels{display:flex;justify-content:space-between;margin-top:7px;color:var(--muted-2);font-size:9px}
.profilelist{display:grid;gap:0}.profilelist .rank{min-height:45px}
.profilelist .ranktext{display:flex;flex-direction:column}.profilelist .ranktext small{color:var(--muted);font-size:9px}
.profileempty{padding:18px 0;color:var(--muted);font-size:11px}
.coveragenote{margin-top:14px;padding:11px 13px;border:1px solid var(--line);border-radius:10px;background:var(--panel-soft);color:var(--muted);font-size:10px}
.contentinsightgrid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:18px}
.contentinsightcolumn{min-width:0}.contentinsightcolumn h3{margin:0 0 9px;color:var(--heading);font-size:12px}
.sentimentbar{display:flex;height:9px;border-radius:99px;overflow:hidden;background:var(--line);margin:10px 0}
.sentimentbar span{display:block;height:100%}.sentimentbar .positive{background:#72988e}.sentimentbar .neutral{background:#aebdca}.sentimentbar .negative{background:#a97979}
.sentimentlegend{display:flex;gap:10px;flex-wrap:wrap;color:var(--muted);font-size:9px}
.sentimentlegend i{display:inline-block;width:7px;height:7px;border-radius:2px;margin-right:4px;background:#aebdca}.sentimentlegend .positive i{background:#72988e}.sentimentlegend .negative i{background:#a97979}
.signalgrid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px}
.signalitem{padding:9px;border:1px solid var(--line);border-radius:9px;background:var(--panel-soft)}
.signalitem span,.signalitem strong{display:block}.signalitem span{color:var(--muted);font-size:9px}.signalitem strong{margin-top:3px;color:var(--heading);font-size:15px}
.topicchips{display:flex;gap:5px;flex-wrap:wrap;margin-bottom:10px}
.sampleprogress{height:7px;border-radius:99px;background:var(--line);overflow:hidden;margin-top:10px}.sampleprogress span{display:block;height:100%;background:var(--primary)}
.reviewdetails{margin-top:14px;scroll-margin-top:150px;border:1px solid var(--line);border-radius:13px;background:var(--panel);overflow:hidden}
.reviewdetails summary{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:15px 17px;cursor:pointer;list-style:none;color:var(--heading);font-weight:750}
.reviewdetails summary::-webkit-details-marker{display:none}.reviewdetails summary::after{content:"＋";color:var(--muted);font-size:16px}.reviewdetails[open] summary::after{content:"−"}
.reviewsummarycopy{display:flex;flex-direction:column;gap:3px}.reviewsummarycopy small{color:var(--muted);font-size:9px;font-weight:500}
.reviewresults{display:grid;gap:9px;padding:0 17px 17px}
.reviewevidence{padding:12px;border:1px solid var(--line);border-radius:11px;background:var(--panel-soft)}
.reviewevidencehead{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px}
.reviewexcerpt{margin:0;color:var(--heading);font-size:12px;line-height:1.55}
.reviewmeta,.reviewreasons{display:flex;gap:5px;flex-wrap:wrap;margin-top:8px}.reviewmeta{color:var(--muted);font-size:9px}
.reviewreason{padding:4px 7px;border-radius:7px;background:#e8eef2;color:var(--muted);font-size:9px}
.reviewstatus{padding:12px;color:var(--muted);font-size:10px}
.crisisqueue{margin-top:14px}.reviewmemberlist{display:grid;gap:7px}
.reviewmember{display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:11px;padding:10px;border:1px solid var(--line);border-radius:11px;color:inherit;text-decoration:none;background:var(--panel-soft)}
.reviewmember:hover{border-color:#9aabba}.reviewmember .memberavatar{width:34px;height:34px;border-radius:9px}
.reviewmembercopy{display:flex;flex-direction:column;gap:2px;min-width:0}.reviewmembercopy strong{color:var(--heading)}.reviewmembercopy small{color:var(--muted);font-size:9px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.reviewlevel{padding:5px 8px;border-radius:8px;font-size:9px;font-weight:800;text-transform:uppercase;letter-spacing:.05em;background:#e8eef2;color:#50667a}
.reviewlevel.urgent{background:#f2e2e1;color:#8a4f4b}.reviewlevel.elevated{background:#eee8dc;color:#806a42}
.audienceintro{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:end;gap:24px;margin-top:14px}.audienceintro h2,.audienceintro p{margin:0}.audienceintro p{margin-top:4px}.audienceshapeline{margin-bottom:7px}
.audiencetoolbar{display:flex;align-items:end;justify-content:flex-end;gap:12px}.audiencegoal{width:330px}.audiencegoal>span{display:block;min-height:22px;color:#475467;font-size:10px;font-weight:650}.audiencegoal .select{width:100%}
.audiencemodes{display:grid;grid-template-columns:repeat(2,1fr);padding:3px;border:1px solid var(--line-strong);border-radius:9px;background:var(--panel-soft);height:38px}.audiencemodes button{min-width:82px;padding:4px 11px;border:0;border-radius:6px;background:transparent;color:var(--muted);cursor:pointer;font-size:10px;font-weight:750}.audiencemodes button.active{background:#fff;color:var(--heading);box-shadow:0 1px 3px #19304318}
.audiencebuilder{margin-top:14px}.audiencebuilder .field{display:grid;grid-template-rows:minmax(28px,auto) 38px;align-content:end;min-width:0}.audiencebuilder .field label{display:flex;align-items:flex-end;margin:0;padding-bottom:6px;line-height:1.2}.audiencebuilder .field .input,.audiencebuilder .field .select{height:38px}
.audienceperiods{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));align-items:stretch;gap:14px}
.audienceperiod{min-width:0;margin:0;padding:16px;border:1px solid var(--line);border-radius:12px;background:var(--panel-soft)}
.audienceperiod legend{display:flex;align-items:baseline;gap:8px;padding:0 7px;color:var(--heading)}.audienceperiod legend span{color:var(--muted);font-size:9px}
.audiencefields{display:grid;grid-template-columns:repeat(2,minmax(120px,1fr));align-items:end;gap:11px}.audienceperiod>.audienceadvanced{margin-top:14px;padding-top:14px;border-top:1px solid var(--line)}
.audienceprimaryfilters{display:grid;grid-template-columns:minmax(220px,300px) minmax(0,1fr);align-items:stretch;gap:12px;margin-top:14px}.audiencesimplenote{display:flex;flex-direction:column;justify-content:center;padding:10px 13px;border:1px solid var(--line);border-radius:10px;background:var(--panel-soft)}.audiencesimplenote strong{color:var(--heading);font-size:10px}.audiencesimplenote span{margin-top:3px;color:var(--muted);font-size:9px}
.audienceadvancedpanel{margin-top:18px;padding-top:2px;border-top:1px solid var(--line)}.audiencefilters{display:grid;grid-template-columns:repeat(4,minmax(130px,1fr));align-items:end;gap:11px}
.audiencebuilder[data-mode="simple"] .audienceadvanced{display:none}
.audiencebuilder[data-periods="single"] .audienceperiods,.audiencebuilder[data-periods="cohort"] .audienceperiods{grid-template-columns:minmax(0,1fr)}
.audiencebuilder[data-periods="single"] .audiencecomparisonperiod,.audiencebuilder[data-periods="cohort"] .audiencecomparisonperiod,.audiencebuilder[data-periods="single"] .audiencecomparisononly,.audiencebuilder[data-periods="cohort"] .audiencecomparisononly,.audiencebuilder[data-periods="cohort"] .audiencejoinfilter{display:none}
.audience-section-title{margin:15px 0 10px}.audiencelogic{display:grid;grid-template-columns:100px minmax(0,1fr);align-items:start;gap:10px;margin-top:16px;padding:12px;border:1px solid var(--line);border-radius:10px;background:var(--panel-soft)}.audiencelogic>strong{padding-top:4px;color:var(--heading);font-size:10px}.audiencelogic>div{display:flex;gap:5px;flex-wrap:wrap}.audiencelogic span{padding:4px 7px;border:1px solid var(--line);border-radius:7px;background:#fff;color:var(--muted);font-size:9px}
.audienceactions{align-items:center;margin-top:14px;padding-top:14px;border-top:1px solid var(--line)}.audienceactions .muted{margin-left:auto;max-width:520px;text-align:right}.audience-results{margin-top:14px}.audience-results .panelhead>.row{align-self:center}
.audiencetable{min-width:1120px}.audiencetable[data-periods="single"],.audiencetable[data-periods="cohort"]{min-width:820px}.audiencetable td>small,.audiencetable td>strong{display:block}.audiencetable td>small{margin-top:3px}
.audiencedelta{display:flex;flex-direction:column;align-items:flex-start;gap:3px}
@media(max-width:1180px){.membermetrics{grid-template-columns:repeat(3,1fr)}.profilefacts{grid-template-columns:repeat(2,1fr)}.audiencefilters{grid-template-columns:repeat(3,minmax(120px,1fr))}}
@media(max-width:900px){.audienceintro{grid-template-columns:1fr}.audiencetoolbar{justify-content:flex-start}.audienceperiods{grid-template-columns:1fr}}
@media(max-width:820px){.memberdetailgrid{grid-template-columns:1fr}.membermetrics{grid-template-columns:repeat(2,1fr)}.profilehero{align-items:flex-start;flex-direction:column}.contentinsightgrid{grid-template-columns:1fr}.audiencefilters{grid-template-columns:repeat(2,minmax(120px,1fr))}.audienceactions .muted{width:100%;margin-left:0;text-align:left}.audiencelogic{grid-template-columns:1fr}}
@media(max-width:540px){.membermetrics,.profilefacts{grid-template-columns:1fr}.audiencetoolbar{align-items:stretch;flex-direction:column}.audiencegoal{width:100%}.audiencefields,.audiencefilters,.audienceprimaryfilters{grid-template-columns:1fr}}
`;

const NAV_ICON_PATHS = Object.freeze({
  overview: '<path d="m3 10.5 9-7.5 9 7.5"/><path d="M5.5 9.5V21h13V9.5"/><path d="M9.5 21v-6h5v6"/>',
  kpis: '<path d="M4 20V11"/><path d="M10 20V5"/><path d="M16 20v-7"/><path d="M22 20H2"/>',
  boards: '<rect x="3" y="3" width="8" height="8" rx="2"/><rect x="13" y="3" width="8" height="5" rx="2"/><rect x="3" y="13" width="8" height="8" rx="2"/><rect x="13" y="10" width="8" height="11" rx="2"/>',
  explore: '<circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2 5-5 2 2-5 5-2Z"/><circle cx="12" cy="12" r=".6" fill="currentColor" stroke="none"/>',
  topics: '<path d="M21 15a4 4 0 0 1-4 4H8l-5 3v-7a4 4 0 0 1-1-2.6V7a4 4 0 0 1 4-4h11a4 4 0 0 1 4 4Z"/><path d="M7 8h10M7 12h7"/>',
  agent: '<path d="m12 3 1.1 3.1L16 7.3l-2.9 1.1L12 12l-1.1-3.6L8 7.3l2.9-1.2L12 3Z"/><path d="m18.5 13 .8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2Z"/><path d="M5 13v7M2 16.5h6"/>',
  members: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/>',
  audience: '<path d="M4 5h16M7 12h10M10 19h4"/><circle cx="5" cy="5" r="2"/><circle cx="18" cy="12" r="2"/><circle cx="9" cy="19" r="2"/>',
  settings: '<path d="M4 6h10M18 6h2M4 12h3M11 12h9M4 18h7M15 18h5"/><circle cx="16" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="13" cy="18" r="2"/>',
  sql: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v6c0 1.7 3.6 3 8 3s8-1.3 8-3V5"/><path d="M4 11v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/>',
  activation: '<circle cx="9" cy="8" r="4"/><path d="M2 21v-2a6 6 0 0 1 6-6h2"/><path d="M17 11v8M13 15h8"/>',
  retention: '<path d="M20 7h-6V1"/><path d="M20 7a9 9 0 1 0 1 9"/>',
  channels: '<path d="M5 9h14M4 15h14M10 3 8 21M16 3l-2 18"/>',
  engagement: '<path d="M7 13.5 12 18l5-4.5a3.5 3.5 0 0 0-5-5 3.5 3.5 0 0 0-5 5Z"/><path d="M4 4v4M2 6h4M20 4v4M18 6h4"/>',
  reports: '<path d="M6 2h8l4 4v16H6Z"/><path d="M14 2v5h5M9 17v-3M12 17v-6M15 17v-2"/>',
});

function navIcon(name) {
  const paths = NAV_ICON_PATHS[name] ?? NAV_ICON_PATHS.explore;
  return `<svg class="navsvg" aria-hidden="true" focusable="false" viewBox="0 0 24 24">${paths}</svg>`;
}

function shell({ guilds, guild, view, title, subtitle, body, actions = '', days = 7 }) {
  const nav = [
    ['overview', 'overview', 'Overview', 'Daily command center and crisis response'],
    ['kpis', 'kpis', 'KPIs', 'Deep analysis, charts, and measurements'],
    ['boards', 'boards', 'Boards', 'Saved and custom dashboards'],
    ['explore', 'explore', 'Explore', 'Filter and drill into activity'],
    ['engagement', 'engagement', 'Engagement', 'Announcement reactions and event interest'],
    ['content', 'topics', 'Topics', 'Topics, sentiment, and issues'],
    ['agent', 'agent', 'Agent', 'Ask the optional analytics agent'],
    ['members', 'members', 'Members', 'Search and segment members'],
    ['audiences', 'audience', 'Audiences', 'Compare activity windows and export cohorts'],
    ['controls', 'settings', 'Settings', 'Dashboard and tracking settings'],
  ];
  if (process.env.DASHBOARD_SQL_ENABLED === 'true') {
    nav.push(['sql', 'sql', 'SQL', 'Read-only data workspace']);
  }
  const shortcuts = [
    ['activation', 'Activation', `/?guild=${guild.id}&view=kpis&days=30#activation`, 'Open the activation funnel'],
    ['retention', 'Retention', `/?guild=${guild.id}&view=kpis&days=30#retention`, 'Open retention checkpoints'],
    ['channels', 'Channels', `/?guild=${guild.id}&view=explore&days=${days}#channels`, 'Review channel performance'],
    ['reports', 'Reports', `/?guild=${guild.id}&view=kpis&days=30#reports`, 'Open saved KPI reports'],
  ];
  const guildIcon = guild.iconURL?.({ extension: 'png', size: 64 });
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#172b3b"><title>${escapeHtml(title)} · Pulseboard</title><style>${STYLES}${KPI_STYLES}${COMMAND_STYLES}${AGENT_STYLES}${ANALYTICS_STYLES}${MEMBER_STYLES}</style></head><body>
  <a class="skiplink" href="#main-content">Skip to dashboard</a>
  <aside class="rail" aria-label="Primary navigation">
    <a class="railbrand" href="/?guild=${guild.id}&view=overview&days=1" aria-label="Pulseboard overview"><span class="railbrandcopy"><strong>Pulseboard</strong><span>Analytics</span></span></a>
    <div class="railsection">Workspace</div>
    <nav class="railnav">${nav.map(([id, icon, label, description]) => {
      const destinationDays = id === 'overview' ? 1 : id === 'kpis' ? 30 : days;
      return `<a class="nav ${view === id ? 'active' : ''}" href="/?guild=${guild.id}&view=${id}&days=${destinationDays}" title="${escapeHtml(description)}" ${view === id ? 'aria-current="page"' : ''}><span class="navicon">${navIcon(icon)}</span><span>${label}</span></a>`;
    }).join('')}</nav>
    <div class="railsection">Explore</div>
    <nav class="railnav">${shortcuts.map(([icon, label, href, description]) => `<a class="nav secondary" href="${href}" title="${escapeHtml(description)}"><span class="navicon">${navIcon(icon)}</span><span>${label}</span></a>`).join('')}</nav>
    <div class="railfoot"><div class="railhealth" title="Data collection operational"><span class="statusdot"></span><span>Live tracking</span></div><form method="post" action="/logout"><button class="button signout" type="submit">Sign out</button></form></div>
  </aside>
  <div class="workspace">
    <header class="topbar">
      <div class="pageheading"><div class="eyebrow">Community analytics</div><h1>${escapeHtml(title)}</h1><span class="muted">${escapeHtml(subtitle)}</span></div>
      <div class="headercontrols">
        <div class="utilityrow">
          <label class="serverpicker" aria-label="Discord server">${guildIcon ? `<img alt="" src="${escapeHtml(guildIcon)}">` : `<span class="fallback">${escapeHtml(guild.name[0])}</span>`}<select class="select" onchange="location.href='/?guild='+this.value+'&view=${view}&days=${days}'">${guilds.map((item) => `<option value="${item.id}" ${item.id === guild.id ? 'selected' : ''}>${escapeHtml(item.name)}</option>`).join('')}</select></label>
          <form class="globalsearch" method="get"><input type="hidden" name="guild" value="${guild.id}"><input type="hidden" name="view" value="members"><input class="input" name="q" aria-label="Search members" placeholder="Search members"></form>
          <span class="livepill"><span class="statusdot"></span>Live data</span>
        </div>
        <div class="actionrow"${actions ? '' : ' aria-hidden="true"'}>${actions}</div>
      </div>
    </header>
    <main id="main-content" class="content">${body}<footer class="pagefooter"><span>Pulseboard community intelligence</span><span><span class="badge"><span class="statusdot"></span>Private · SQLite connected</span></span></footer></main>
  </div>
  <script>
  document.querySelectorAll('[data-tabs]').forEach(group=>{const tabs=[...group.querySelectorAll('[data-tab]')];const panes=[...group.querySelectorAll('[data-pane]')];tabs.forEach(tab=>tab.addEventListener('click',()=>{tabs.forEach(item=>{item.classList.toggle('active',item===tab);item.setAttribute('aria-selected',item===tab?'true':'false')});panes.forEach(pane=>{pane.hidden=pane.dataset.pane!==tab.dataset.tab})}))});
  const audienceBuilder=document.querySelector('[data-audience-builder]');if(audienceBuilder){const modeInput=audienceBuilder.querySelector('[data-audience-mode-input]');const modeButtons=[...document.querySelectorAll('[data-audience-mode-button]')];modeButtons.forEach(button=>button.addEventListener('click',()=>{const mode=button.dataset.audienceModeButton;audienceBuilder.dataset.mode=mode;modeInput.value=mode;modeButtons.forEach(item=>{const active=item===button;item.classList.toggle('active',active);item.setAttribute('aria-pressed',active?'true':'false')})}))}
  const syncSectionTabs=()=>document.querySelectorAll('.viewtabs').forEach(group=>{const links=[...group.querySelectorAll('a[href^="#"]')];const matched=links.some(link=>link.hash===location.hash);links.forEach((link,index)=>{const active=matched?link.hash===location.hash:index===0;link.classList.toggle('active',active);if(active)link.setAttribute('aria-current','location');else link.removeAttribute('aria-current')})});syncSectionTabs();addEventListener('hashchange',syncSectionTabs);
  const hashName=location.hash.slice(1);const hashTab=document.querySelector('[data-tab="'+hashName+'"]');if(hashTab){hashTab.click();document.getElementById(hashName)?.scrollIntoView()};
  const pbTooltip=document.createElement('div');pbTooltip.className='pb-tooltip';pbTooltip.setAttribute('role','tooltip');document.body.append(pbTooltip);
  const showTip=(target,x,y)=>{pbTooltip.textContent=target.dataset.tooltip||'';pbTooltip.style.left=Math.max(90,Math.min(innerWidth-90,x))+'px';pbTooltip.style.top=Math.max(55,y)+'px';pbTooltip.classList.add('visible')};
  document.querySelectorAll('[data-tooltip]').forEach(target=>{if(!target.hasAttribute('tabindex'))target.tabIndex=0;target.addEventListener('pointerenter',event=>showTip(target,event.clientX,event.clientY));target.addEventListener('pointermove',event=>showTip(target,event.clientX,event.clientY));target.addEventListener('pointerleave',()=>pbTooltip.classList.remove('visible'));target.addEventListener('focus',()=>{const box=target.getBoundingClientRect();showTip(target,box.left+box.width/2,box.top)});target.addEventListener('blur',()=>pbTooltip.classList.remove('visible'))});
  document.querySelectorAll('[data-review-panel]').forEach(panel=>panel.addEventListener('toggle',async()=>{
    if(!panel.open||panel.dataset.loaded)return;
    const results=panel.querySelector('[data-review-results]');
    panel.dataset.loaded='loading';
    results.textContent='Loading encrypted evidence…';
    try{
      const response=await fetch(panel.dataset.endpoint,{headers:{'x-pulseboard-request':'1'},cache:'no-store'});
      const payload=await response.json();
      if(!response.ok)throw new Error(payload.error||'Could not load evidence');
      results.textContent='';
      if(!payload.enabled){results.textContent='Review evidence is disabled.';panel.scrollIntoView({block:'center'});return}
      if(!payload.items.length){results.textContent='No unexpired evidence is available. Evidence begins with newly analyzed messages and is deleted automatically.';panel.scrollIntoView({block:'center'});return}
      const flagName=value=>({fud:'FUD-like',scam:'Scam solicitation',spam:'Spam',profanity:'Profanity'}[value]||value);
      payload.items.forEach(item=>{
        const article=document.createElement('article');article.className='reviewevidence';
        const head=document.createElement('div');head.className='reviewevidencehead';
        const sentiment=document.createElement('span');sentiment.className='tag '+(item.sentiment==='negative'?'warn':item.sentiment==='positive'?'good':'');sentiment.textContent=item.sentiment+' · '+Number(item.sentimentScore).toFixed(1);
        const time=document.createElement('small');time.className='muted';time.textContent=new Date(item.createdAt).toLocaleString();
        head.append(sentiment,time);
        const excerpt=document.createElement('p');excerpt.className='reviewexcerpt';excerpt.textContent='“'+item.excerpt+'”';
        const meta=document.createElement('div');meta.className='reviewmeta';meta.textContent='#'+item.channelName+(item.topicLabels.length?' · '+item.topicLabels.join(', '):'');
        const reasons=document.createElement('div');reasons.className='reviewreasons';
        const sentimentTerms=item.evidence?.sentiment?.[item.sentiment]||[];
        const flagTerms=Object.entries(item.evidence?.flags||{}).flatMap(([flag,terms])=>(terms||[]).map(term=>flagName(flag)+': '+term));
        const labels=[...new Set([...sentimentTerms.map(term=>'Sentiment: '+term),...flagTerms])];
        if(!labels.length)labels.push('Combined local heuristic score');
        labels.forEach(label=>{const reason=document.createElement('span');reason.className='reviewreason';reason.textContent=label;reasons.append(reason)});
        article.append(head,excerpt,meta,reasons);results.append(article);
      });
      panel.scrollIntoView({block:'center'});
    }catch(error){results.textContent=error.message;panel.dataset.loaded=''}
  }));
  const hashReview=document.getElementById(hashName);if(hashReview?.matches('[data-review-panel]')){hashReview.open=true;hashReview.scrollIntoView({block:'center'})}
  </script>
  </body></html>`;
}

function selectedGuild(client, selectedGuildId) {
  const guilds = [...client.guilds.cache.values()];
  return { guilds, guild: client.guilds.cache.get(selectedGuildId) ?? guilds[0] };
}

export function getMemberRows(
  guild,
  store,
  params = new URLSearchParams(),
  sourceProfiles = null,
) {
  const query = (params.get('q') ?? '').trim().toLowerCase();
  const role = params.get('role') ?? '';
  const state = params.get('state') ?? 'all';
  const minMessages = Math.max(0, Number(params.get('minMessages')) || 0);
  const lastDays = Math.max(0, Number(params.get('lastDays')) || 0);
  const cutoff = lastDays ? Date.now() - lastDays * 86_400_000 : 0;
  const sort = params.get('sort') ?? 'messages';
  const direction = params.get('direction') === 'asc' ? 1 : -1;
  const profiles = sourceProfiles
    ?? store.listMemberProfiles?.(
      guild.id,
      DASHBOARD_MEMBER_LIMIT,
      { includeRoleHistory: false },
    )
    ?? [];
  const rows = profiles.map((profile) => ({
    ...profile,
    name: guild.members.cache.get(profile.userId)?.displayName ?? profile.userId,
    roleNames: profile.currentRoles.map((id) => guild.roles?.cache.get(id)?.name ?? id),
  })).filter((row) => {
    if (query && !row.name.toLowerCase().includes(query) && !row.userId.includes(query)) return false;
    if (role && !row.currentRoles.includes(role)) return false;
    if (state === 'active' && row.leftAt) return false;
    if (state === 'left' && !row.leftAt) return false;
    if (row.messageCount < minMessages) return false;
    if (cutoff && (!row.lastMessageAt || new Date(row.lastMessageAt).getTime() < cutoff)) return false;
    return true;
  });
  const value = {
    name: (row) => row.name.toLowerCase(),
    joined: (row) => row.firstSeen ?? '',
    lastMessage: (row) => row.lastMessageAt ?? '',
    messages: (row) => row.messageCount,
    channels: (row) => row.channelsPostedIn.length,
  }[sort] ?? ((row) => row.messageCount);
  rows.sort((a, b) => {
    const left = value(a);
    const right = value(b);
    return (left < right ? -1 : left > right ? 1 : 0) * direction;
  });
  return rows;
}

export function membersCsv(guild, store, params) {
  const rows = getMemberRows(guild, store, params);
  return [
    ['discord_user_id', 'display_name', 'first_seen', 'last_message_at', 'lifetime_messages', 'channels_posted_in', 'current_roles', 'left_at'],
    ...rows.map((row) => [
      row.userId,
      row.name,
      row.firstSeen,
      row.lastMessageAt,
      row.messageCount,
      row.channelsPostedIn.length,
      row.roleNames.join(' | '),
      row.leftAt,
    ]),
  ].map((row) => row.map(csvCell).join(',')).join('\n');
}

function resolveAudienceRows(guild, store, params, {
  exportAll = false,
  now = new Date(),
} = {}) {
  const query = normalizeAudienceQuery(params, now);
  const page = Math.max(1, Number(params.get('page')) || 1);
  if (exportAll) {
    query.limit = DASHBOARD_MEMBER_LIMIT;
    query.offset = 0;
  } else {
    query.offset = (page - 1) * query.limit;
  }
  const result = store.queryMemberAudience?.(guild.id, query) ?? {
    total: 0,
    rows: [],
    truncated: false,
  };
  return {
    ...result,
    page,
    query,
    rows: result.rows.map((row) => {
      const member = guild.members.cache.get(row.userId);
      return {
        ...row,
        name: member?.displayName ?? row.userId,
        roleNames: row.currentRoles.map((id) => guild.roles?.cache.get(id)?.name ?? id),
      };
    }),
  };
}

const audienceGoalFromParams = (params) => audienceGoal(
  params.get('goal') ?? params.get('preset') ?? 'custom',
);

export function audienceExport(guild, store, params, { now = new Date() } = {}) {
  const result = resolveAudienceRows(guild, store, params, { exportAll: true, now });
  const goal = audienceGoalFromParams(params);
  const comparison = goal.periods === 'compare';
  return {
    generatedAt: now.toISOString(),
    guild: { id: guild.id, name: guild.name },
    criteria: {
      goal,
      ...(comparison
        ? {
          periodA: result.query.periodA,
          periodB: result.query.periodB,
          comparison: result.query.comparison,
        }
        : { period: result.query.periodB }),
      member: result.query.member,
      sort: result.query.sort,
      direction: result.query.direction,
    },
    totalMatches: result.total,
    exportedMembers: result.rows.length,
    truncated: result.truncated,
    members: result.rows.map((row) => ({
      discordUserId: row.userId,
      displayName: row.name,
      firstSeen: row.firstSeen,
      lastMessageAt: row.lastMessageAt,
      daysSilent: row.daysSilent,
      lifetimeMessages: row.lifetimeMessages,
      membershipState: row.leftAt ? 'left' : 'active',
      leftAt: row.leftAt,
      currentRoleIds: row.currentRoles,
      currentRoleNames: row.roleNames,
      ...(comparison
        ? {
          periodA: row.periodA,
          periodB: row.periodB,
          messageChange: row.messageChange,
          messageChangePercent: row.messageChangePercent,
        }
        : { period: row.periodB }),
    })),
  };
}

export function audienceCsvFromExport(exported) {
  const comparison = exported.criteria.goal?.periods !== 'single'
    && exported.criteria.goal?.periods !== 'cohort';
  if (!comparison) {
    const { period } = exported.criteria;
    return [
      [
        'discord_user_id',
        'display_name',
        'membership_state',
        'first_seen',
        'last_message_at',
        'days_silent',
        'lifetime_messages',
        'current_roles',
        `messages_${period.from}_${period.to}`,
        `voice_minutes_${period.from}_${period.to}`,
        `active_days_${period.from}_${period.to}`,
      ],
      ...exported.members.map((row) => [
        row.discordUserId,
        row.displayName,
        row.membershipState,
        row.firstSeen,
        row.lastMessageAt,
        row.daysSilent,
        row.lifetimeMessages,
        row.currentRoleNames.join(' | '),
        row.period.messages,
        (row.period.voiceSeconds / 60).toFixed(1),
        row.period.activeDays,
      ]),
    ].map((row) => row.map(csvCell).join(',')).join('\n');
  }
  const { periodA, periodB } = exported.criteria;
  return [
    [
      'discord_user_id',
      'display_name',
      'membership_state',
      'first_seen',
      'last_message_at',
      'days_silent',
      'lifetime_messages',
      'current_roles',
      `messages_${periodA.from}_${periodA.to}`,
      `voice_minutes_${periodA.from}_${periodA.to}`,
      `active_days_${periodA.from}_${periodA.to}`,
      `messages_${periodB.from}_${periodB.to}`,
      `voice_minutes_${periodB.from}_${periodB.to}`,
      `active_days_${periodB.from}_${periodB.to}`,
      'message_change',
      'message_change_percent',
    ],
    ...exported.members.map((row) => [
      row.discordUserId,
      row.displayName,
      row.membershipState,
      row.firstSeen,
      row.lastMessageAt,
      row.daysSilent,
      row.lifetimeMessages,
      row.currentRoleNames.join(' | '),
      row.periodA.messages,
      (row.periodA.voiceSeconds / 60).toFixed(1),
      row.periodA.activeDays,
      row.periodB.messages,
      (row.periodB.voiceSeconds / 60).toFixed(1),
      row.periodB.activeDays,
      row.messageChange,
      row.messageChangePercent === null ? '' : row.messageChangePercent.toFixed(1),
    ]),
  ].map((row) => row.map(csvCell).join(',')).join('\n');
}

export function audienceCsv(guild, store, params, options = {}) {
  return audienceCsvFromExport(audienceExport(guild, store, params, options));
}

const formatPercent = (value, digits = 0) => (
  value === null || value === undefined ? '—' : `${Number(value).toFixed(digits)}%`
);

const clampPercent = (value) => Math.max(0, Math.min(100, Number(value) || 0));

const metricDelta = (metric) => {
  if (metric.changePercent === null) return '<span class="metricdelta">No prior baseline</span>';
  const direction = metric.changePercent >= 0 ? 'up' : 'down';
  const prefix = metric.changePercent >= 0 ? '+' : '';
  return `<span class="metricdelta ${direction}">${prefix}${metric.changePercent.toFixed(0)}% vs previous period</span>`;
};

const dailyDelta = (current, previous, suffix = 'vs yesterday') => {
  if (!previous) {
    return `<small>${current ? 'Activity started today' : 'No activity yet'}</small>`;
  }
  const change = ((current - previous) / previous) * 100;
  const direction = change >= 0 ? 'up' : 'down';
  const prefix = change >= 0 ? '+' : '';
  return `<small class="metricdelta ${direction}">${prefix}${change.toFixed(0)}% ${suffix}</small>`;
};

const rangeQuery = (range) => (
  range.custom
    ? `from=${encodeURIComponent(range.start)}&to=${encodeURIComponent(range.end)}`
    : `days=${range.days}`
);

function rangeControls(guild, view, range, extra = '') {
  return `<form class="datecontrols" method="get">
    <input type="hidden" name="guild" value="${guild.id}">
    <input type="hidden" name="view" value="${view}">
    <div class="field range-preset"><label>Preset</label><select class="select" name="days" onchange="this.form.querySelector('[name=from]').value='';this.form.querySelector('[name=to]').value='';this.form.requestSubmit()">${[1, 7, 14, 30, 60, 90, 180, 365].map((value) => `<option value="${value}" ${!range.custom && value === range.days ? 'selected' : ''}>${value} day${value === 1 ? '' : 's'}</option>`).join('')}</select></div>
    <div class="field range-date"><label>From</label><input class="input" type="date" name="from" value="${range.custom ? range.start : ''}"></div>
    <div class="field range-date"><label>To</label><input class="input" type="date" name="to" value="${range.custom ? range.end : ''}"></div>
    <button class="button small">Apply</button>
    ${extra}
  </form>`;
}

export function kpiMembersCsv(guild, store, segment = 'atRisk') {
  const rows = store.listKpiMembers?.(guild.id, segment) ?? [];
  return [
    ['discord_user_id', 'display_name', 'segment', 'first_seen', 'first_contribution_at', 'last_active_date', 'inactive_days'],
    ...rows.map((row) => [
      row.userId,
      guild.members.cache.get(row.userId)?.displayName ?? row.userId,
      row.segment,
      row.firstSeen,
      row.firstContributionAt,
      row.lastActiveDate,
      row.inactiveDays,
    ]),
  ].map((row) => row.map(csvCell).join(',')).join('\n');
}

export function renderOverview(
  client,
  store,
  selectedGuildId,
  days = 7,
  params = new URLSearchParams(),
) {
  const { guilds, guild } = selectedGuild(client, selectedGuildId);
  if (!guild) return '<h1>No Discord servers are connected yet.</h1>';
  const range = resolveTimeRange(params, days);
  days = range.days;
  const summary = store.summary(guild.id, days, range.now);
  const report = store.kpiReport(guild.id, days, range.now);
  const dailySeries = store.dailySeries(guild.id, 2, range.now);
  const currentDay = dailySeries.at(-1) ?? {
    date: range.end,
    messages: 0,
    voiceSeconds: 0,
    joins: 0,
    leaves: 0,
    users: {},
    voiceUsers: {},
  };
  const previousDay = dailySeries.at(-2) ?? {
    messages: 0,
    voiceSeconds: 0,
    joins: 0,
    leaves: 0,
    users: {},
    voiceUsers: {},
  };
  const activeToday = new Set([
    ...Object.keys(currentDay.users ?? {}),
    ...Object.keys(currentDay.voiceUsers ?? {}),
  ]).size;
  const activeYesterday = new Set([
    ...Object.keys(previousDay.users ?? {}),
    ...Object.keys(previousDay.voiceUsers ?? {}),
  ]).size;
  const netGrowthToday = currentDay.joins - currentDay.leaves;
  const netGrowthYesterday = previousDay.joins - previousDay.leaves;
  const contentReviewMembers = store.listContentRiskMembers?.(
    guild.id,
    Math.min(30, Math.max(7, days)),
    range.now,
    8,
  ) ?? [];
  const urgentCount = contentReviewMembers.filter((item) => item.level === 'urgent').length;
  const elevatedCount = contentReviewMembers.filter((item) => item.level === 'elevated').length;
  const watchCount = contentReviewMembers.filter((item) => item.level === 'watch').length;
  const alertCount = report.alerts.length;
  const signalCount = contentReviewMembers.length + alertCount;
  const crisisTone = urgentCount ? 'urgent' : elevatedCount || alertCount ? 'elevated' : 'clear';
  const crisisLabel = urgentCount
    ? 'Action required'
    : elevatedCount || alertCount
      ? 'Monitor closely'
      : 'All clear';
  const growthDifference = netGrowthToday - netGrowthYesterday;
  const actions = rangeControls(
    guild,
    'overview',
    range,
    `<a class="button small" href="/?guild=${guild.id}&view=kpis&days=30">Open KPI studio</a><a class="button small" href="/api/guild/${guild.id}/stats.csv?${rangeQuery(range)}">Export CSV</a>`,
  );
  const body = `<section class="dailybrief" aria-label="Today's main KPIs">
    <div class="dailybriefhead"><div><h2>Today at a glance</h2><p>The essential signals for running the community right now.</p></div><span class="dailydate">${escapeHtml(currentDay.date)} · UTC</span></div>
    <div class="dailygrid">
      <article class="dailycard"><span>Active today</span><strong>${activeToday.toLocaleString()}</strong>${dailyDelta(activeToday, activeYesterday)}<small>Message or voice participation</small></article>
      <article class="dailycard"><span>Messages</span><strong>${currentDay.messages.toLocaleString()}</strong>${dailyDelta(currentDay.messages, previousDay.messages)}<small>${summary.messages.toLocaleString()} in the ${range.label.toLowerCase()}</small></article>
      <article class="dailycard"><span>Voice time</span><strong>${formatDuration(currentDay.voiceSeconds)}</strong>${dailyDelta(currentDay.voiceSeconds, previousDay.voiceSeconds)}<small>Across all tracked voice channels</small></article>
      <article class="dailycard"><span>Members joined</span><strong>+${currentDay.joins.toLocaleString()}</strong>${dailyDelta(currentDay.joins, previousDay.joins)}<small>${currentDay.leaves.toLocaleString()} left today</small></article>
      <article class="dailycard"><span>Net growth</span><strong>${netGrowthToday >= 0 ? '+' : ''}${netGrowthToday.toLocaleString()}</strong><small class="metricdelta ${growthDifference >= 0 ? 'up' : 'down'}">${growthDifference >= 0 ? '+' : ''}${growthDifference} vs yesterday</small><small>${summary.joins - summary.leaves >= 0 ? '+' : ''}${summary.joins - summary.leaves} across the selected context</small></article>
    </div>
  </section>

  <div class="sectiontitle"><div><h2>Crisis command center</h2><p>Prioritized risk, member review, and the fastest path to a human decision.</p></div><a class="button small" href="/?guild=${guild.id}&view=content&days=${days}">Open community context</a></div>
  <section class="crisisgrid" aria-label="Crisis management widgets">
    <article class="panel crisisstatus">
      <div class="panelhead"><div><h2>Operational status</h2><span class="muted">${signalCount} signal${signalCount === 1 ? '' : 's'} ${signalCount === 1 ? 'needs' : 'need'} attention</span></div><span class="livepill"><span class="statusdot"></span>Live</span></div>
      <div class="statusflag ${crisisTone}"><i aria-hidden="true"></i><strong>${crisisLabel}</strong></div>
      <div class="statuscounts">
        <div><span>Urgent</span><strong>${urgentCount}</strong></div>
        <div><span>Elevated</span><strong>${elevatedCount}</strong></div>
        <div><span>KPI alerts</span><strong>${alertCount}</strong></div>
      </div>
      <p class="statusnote">${watchCount} watch-level member${watchCount === 1 ? '' : 's'} · ${report.segments.atRisk} lifecycle at risk · ${report.activation.pending} activation pending</p>
    </article>

    <article class="panel crisisqueue" id="content-review-queue">
      <div class="panelhead"><div><h2>Members requiring review</h2><span class="muted">Content-based crisis queue · human decision required</span></div><span class="tag">${signalCount} open</span></div>
      <div class="crisislist">
        ${report.alerts.map((alert) => `<a class="crisisitem" href="/?guild=${guild.id}&view=kpis&days=${days}#engagement"><span class="crisisicon">KPI</span><span class="crisiscopy"><strong>${escapeHtml(alert.metric)}</strong><span>${escapeHtml(alert.message)}</span></span><span class="crisislevel elevated">${formatPercent(alert.changePercent)}</span></a>`).join('')}
        ${contentReviewMembers.map((item) => {
          const member = guild.members.cache.get(item.userId);
          const name = member?.displayName ?? item.userId;
          const reasons = [
            item.scamMessages ? `${item.scamMessages} scam` : '',
            item.fudMessages ? `${item.fudMessages} FUD-like` : '',
            item.spamMessages ? `${item.spamMessages} spam` : '',
            item.profanityMessages ? `${item.profanityMessages} profanity` : '',
            item.negativeMessages ? `${item.negativeMessages} negative` : '',
          ].filter(Boolean).join(' · ');
          return `<a class="crisisitem" href="/?guild=${guild.id}&view=member&member=${encodeURIComponent(item.userId)}&days=30#content-review">${memberAvatar(member, name)}<span class="crisiscopy"><strong>${escapeHtml(name)}</strong><span>${escapeHtml(reasons)} · ${formatPercent(item.negativePercent, 1)} negative</span></span><span class="crisislevel ${escapeHtml(item.level)}">${escapeHtml(item.level)}</span></a>`;
        }).join('')}
        ${contentReviewMembers.length || report.alerts.length ? '' : '<div class="healthy">No KPI or content-review signals currently require action.</div>'}
      </div>
    </article>

    <article class="panel responsekit">
      <div class="panelhead"><div><h2>Response workflow</h2><span class="muted">Move from signal to context quickly</span></div></div>
      <div class="responsesteps">
        <a class="responsestep" href="${contentReviewMembers[0] ? `/?guild=${guild.id}&view=member&member=${encodeURIComponent(contentReviewMembers[0].userId)}&days=30#content-review` : `/?guild=${guild.id}&view=content&days=${days}`}"><b>01</b><span><strong>Review evidence</strong><span>Validate the highest-priority signal.</span></span></a>
        <a class="responsestep" href="/?guild=${guild.id}&view=content&days=${days}"><b>02</b><span><strong>Check context</strong><span>Inspect topics, sentiment, and open issues.</span></span></a>
        <a class="responsestep" href="/?guild=${guild.id}&view=audiences&goal=declining"><b>03</b><span><strong>Measure impact</strong><span>Build the affected member cohort.</span></span></a>
        <a class="responsestep" href="/?guild=${guild.id}&view=explore&days=${days}"><b>04</b><span><strong>Drill into activity</strong><span>Confirm where and when activity changed.</span></span></a>
      </div>
      <p class="coveragenote">Pulseboard prioritizes signals; it does not automatically moderate members or make a final safety decision.</p>
    </article>
  </section>`;
  return shell({
    guilds,
    guild,
    view: 'overview',
    title: 'Daily command center',
    subtitle: `${guild.name} · today’s performance and crisis response`,
    body,
    actions,
    days,
  });
}

export function renderKpis(
  client,
  store,
  selectedGuildId,
  days = 30,
  params = new URLSearchParams(),
) {
  const { guilds, guild } = selectedGuild(client, selectedGuildId);
  if (!guild) return '<h1>No Discord servers are connected yet.</h1>';
  const range = resolveTimeRange(params, days);
  days = range.days;
  const report = store.kpiReport(guild.id, days, range.now);
  const settings = report.definitions;
  const analytics = store.getSettings(guild.id).analytics;
  const onboarding = store.onboardingFunnel?.(guild.id, days, {
    roleId: analytics.onboardingRoleId,
    activationWindowDays: settings.activationWindowDays,
    now: range.now,
  });
  const comparison = Object.fromEntries(
    report.comparisons.map((metric) => [metric.label, metric]),
  );
  const retention = Object.fromEntries(
    report.retention.map((metric) => [metric.day, metric]),
  );
  const series = store.dailySeries(guild.id, days, range.now);
  const maxMessages = Math.max(1, ...series.map((day) => day.messages));
  const maxVoice = Math.max(1, ...series.map((day) => day.voiceSeconds));
  const maxAudience = Math.max(1, report.audience.mau);
  const weekly = store.listWeeklySnapshots?.(guild.id, 12) ?? [];
  const atRisk = (store.listKpiMembers?.(guild.id, 'atRisk') ?? []).slice(0, 10);
  const d7 = retention[7] ?? { rate: null, retained: 0, eligible: 0 };
  const activationRate = clampPercent(report.activation.rate);
  const meaningfulShare = clampPercent(
    (report.engagement.meaningfulMembers / Math.max(1, report.engagement.activeMembers)) * 100,
  );
  const lifecycle = [
    ['Active', 'active', report.segments.active],
    ['At risk', 'at-risk', report.segments.atRisk],
    ['Dormant', 'dormant', report.segments.dormant],
    ['Churned', 'churned', report.segments.churned],
    ['Never activated', 'never-activated', report.segments.neverActivated],
  ];
  const lifecycleTotal = Math.max(
    1,
    lifecycle.reduce((total, [, , value]) => total + value, 0),
  );
  const actions = rangeControls(
    guild,
    'kpis',
    range,
    `<a class="button small" href="/api/guild/${guild.id}/kpis.json?${rangeQuery(range)}">KPI JSON</a><a class="button small" href="/api/guild/${guild.id}/kpi-members.csv?segment=atRisk">At-risk CSV</a>`,
  );
  const body = `
  <nav class="viewtabs" aria-label="KPI sections"><a class="active" href="#scorecard">Scorecard</a><a href="#activity">Trends</a><a href="#engagement">Engagement</a><a href="#activation">Activation</a><a href="#retention">Retention</a><a href="#lifecycle">Lifecycle</a><a href="#cohorts">Cohorts</a><a href="#reports">Reports</a></nav>

  <section class="measurementgrid" id="scorecard" aria-label="KPI scorecard">
    <article class="measurement"><div class="measurementhead"><span>Active members</span><em>${range.days}d</em></div><strong>${report.engagement.activeMembers.toLocaleString()}</strong>${metricDelta(comparison['Active members'])}<small>Any message or voice activity</small></article>
    <article class="measurement"><div class="measurementhead"><span>Meaningfully engaged</span><em>${meaningfulShare.toFixed(0)}% of active</em></div><strong>${report.engagement.meaningfulMembers.toLocaleString()}</strong>${metricDelta(comparison['Meaningfully engaged members'])}<small>Meets your quality threshold</small></article>
    <article class="measurement"><div class="measurementhead"><span>Messages</span><em>volume</em></div><strong>${report.engagement.messages.toLocaleString()}</strong>${metricDelta(comparison.Messages)}<small>${report.engagement.messagesPerActiveMember.toFixed(1)} per active member</small></article>
    <article class="measurement"><div class="measurementhead"><span>Voice time</span><em>total</em></div><strong>${formatDuration(report.engagement.voiceSeconds)}</strong>${metricDelta(comparison['Voice time'])}<small>Tracked voice participation</small></article>
    <article class="measurement"><div class="measurementhead"><span>WAU / MAU</span><em>stickiness</em></div><strong>${formatPercent(report.audience.wauMauStickiness)}</strong><small>${report.audience.wau} weekly · ${report.audience.mau} monthly</small></article>
    <article class="measurement"><div class="measurementhead"><span>Activation</span><em>${settings.activationWindowDays}d window</em></div><strong>${formatPercent(report.activation.rate)}</strong><small>${report.activation.activated}/${report.activation.eligible} eligible members</small></article>
    <article class="measurement"><div class="measurementhead"><span>D7 retention</span><em>${d7.retained}/${d7.eligible}</em></div><strong>${formatPercent(d7.rate)}</strong><small>Exact-day return after joining</small></article>
    <article class="measurement"><div class="measurementhead"><span>At risk</span><em>lifecycle</em></div><strong>${report.segments.atRisk.toLocaleString()}</strong><small>${report.segments.dormant} dormant · ${report.segments.churned} churned</small></article>
  </section>

  <section class="kpivisgrid">
    <article class="panel wide" id="activity">
      <div class="panelhead"><div><h2>Activity over time</h2><span class="muted">${escapeHtml(range.label)} · click a day to explore</span></div><div class="legend"><span class="legenditem"><i class="swatch"></i>Messages</span><span class="legenditem"><i class="swatch voice"></i>Voice</span></div></div>
      <div class="kpi-chart">${series.map((day) => `<a class="kpi-chartday" href="/?guild=${guild.id}&view=explore&from=${day.date}&to=${day.date}" data-tooltip="${escapeHtml(`${day.date}\n${day.messages} messages\n${Math.round(day.voiceSeconds / 60)} voice minutes\nClick to drill down`)}"><span class="kpi-chartbar" style="height:${Math.max(1, (day.messages / maxMessages) * 100)}%"></span><span class="kpi-chartbar voice" style="height:${Math.max(1, (day.voiceSeconds / maxVoice) * 100)}%"></span></a>`).join('')}</div>
      <div class="chartlabels"><span>${escapeHtml(series[0]?.date ?? '')}</span><span>${escapeHtml(series.at(-1)?.date ?? '')}</span></div>
    </article>

    <article class="panel">
      <div class="panelhead"><div><h2>Audience reach</h2><span class="muted">How activity expands by window</span></div></div>
      <div class="audienceladder">
        ${[
          ['DAU', report.audience.dau],
          ['WAU', report.audience.wau],
          ['MAU', report.audience.mau],
        ].map(([label, value]) => `<div class="audiencerow"><span>${label}</span><div class="audiencebar"><i style="width:${Math.max(value ? 4 : 0, (value / maxAudience) * 100).toFixed(1)}%"></i></div><strong>${value}</strong></div>`).join('')}
      </div>
      <div class="qualitygrid mt-14"><div class="qualitymetric"><span>DAU / MAU</span><strong>${formatPercent(report.audience.dauMauStickiness)}</strong></div><div class="qualitymetric"><span>WAU / MAU</span><strong>${formatPercent(report.audience.wauMauStickiness)}</strong></div></div>
    </article>

    <article class="panel" id="retention">
      <div class="panelhead"><div><h2>Retention checkpoints</h2><span class="muted">Exact-day return after joining</span></div></div>
      <div class="retentionchart">${report.retention.map((metric) => `<div class="retentionrow" data-tooltip="${escapeHtml(`Day ${metric.day}\n${metric.retained}/${metric.eligible} eligible members retained`)}"><span>Day ${metric.day}</span><div class="retentionbar"><i style="width:${clampPercent(metric.rate).toFixed(1)}%"></i></div><strong>${formatPercent(metric.rate)}</strong></div>`).join('')}</div>
    </article>

    <article class="panel wide">
      <div class="panelhead"><div><h2>Period movement</h2><span class="muted">Current period versus ${report.period.previousStart} to ${report.period.previousEnd}</span></div><div class="legend"><span class="legenditem"><i class="swatch"></i>Current</span><span class="legenditem"><i class="swatch voice"></i>Previous</span></div></div>
      <div class="comparisonchart">${report.comparisons.map((metric) => {
        const maximum = Math.max(1, metric.current, metric.previous);
        return `<div class="comparisonrow" data-tooltip="${escapeHtml(`${metric.label}\nCurrent: ${metric.label === 'Voice time' ? formatDuration(metric.current) : metric.current.toLocaleString()}\nPrevious: ${metric.label === 'Voice time' ? formatDuration(metric.previous) : metric.previous.toLocaleString()}`)}"><span>${escapeHtml(metric.label)}</span><div class="comparisonbars"><div class="comparisonbar current"><i style="width:${((metric.current / maximum) * 100).toFixed(1)}%"></i></div><div class="comparisonbar"><i style="width:${((metric.previous / maximum) * 100).toFixed(1)}%"></i></div></div><strong>${formatPercent(metric.changePercent)}</strong></div>`;
      }).join('')}</div>
    </article>

    <article class="panel full" id="engagement">
      <div class="panelhead"><div><h2>Engagement health</h2><span class="muted">Reach, depth, and reactivation in one measurement matrix</span></div></div>
      ${report.alerts.length
        ? report.alerts.map((alert) => `<div class="alert">${escapeHtml(alert.message)}</div>`).join('')
        : '<div class="healthy">No configured decline alerts were triggered.</div>'}
      <div class="segmentgrid engagement-metrics mt-14">
        <div class="segment"><span class="muted">DAU</span><strong>${report.audience.dau}</strong></div>
        <div class="segment"><span class="muted">Reactivated</span><strong>${report.engagement.reactivatedMembers}</strong></div>
        <div class="segment"><span class="muted">Avg active days</span><strong>${report.engagement.averageActiveDays.toFixed(1)}</strong></div>
        <div class="segment"><span class="muted">Top 10% share</span><strong>${formatPercent(report.engagement.contributorConcentration)}</strong></div>
        <div class="segment"><span class="muted">New-member share</span><strong>${formatPercent(report.engagement.newMemberMessageShare)}</strong></div>
      </div>
    </article>

    <article class="panel full" id="lifecycle">
      <div class="panelhead"><div><h2>Lifecycle distribution</h2><span class="muted">Current members by recency of recorded activity</span></div><a class="button small" href="/?guild=${guild.id}&view=members&state=active">Open members</a></div>
      <div class="lifecyclebar" aria-label="Lifecycle distribution">${lifecycle.map(([label, status, value]) => `<span class="${status}" style="width:${((value / lifecycleTotal) * 100).toFixed(1)}%" data-tooltip="${escapeHtml(`${label}\n${value} members\n${((value / lifecycleTotal) * 100).toFixed(1)}% of classified members`)}"></span>`).join('')}</div>
      <div class="lifecyclelegend">${lifecycle.map(([label, , value]) => `<div><span>${escapeHtml(label)}</span><strong>${value.toLocaleString()}</strong></div>`).join('')}</div>
      <div class="segmentgrid lifecycle-segments mt-14">${lifecycle.map(([label, status, value]) => `<article class="segment"><span class="muted lifecycle-label"><i class="lifecycle-dot ${status}" aria-hidden="true"></i>${label}</span><strong>${value.toLocaleString()}</strong></article>`).join('')}</div>
    </article>
  </section>

  <div class="sectiontitle" id="activation"><div><h2>Activation funnel</h2><p>${settings.activationWindowDays}-day path from joining to first meaningful contribution.</p></div><span class="tag">${formatPercent(report.activation.rate)} activated</span></div>
  <section class="panel"><div class="funnel">${[
    ['Joined', report.activation.joined],
    ['Eligible', report.activation.eligible],
    ['Activated', report.activation.activated],
    ['Pending', report.activation.pending],
    ['Median time', report.activation.medianHours === null ? '—' : `${report.activation.medianHours.toFixed(1)}h`],
  ].map(([label, value]) => `<div class="funnelstep"><span class="muted">${escapeHtml(label)}</span><strong>${typeof value === 'number' ? value.toLocaleString() : escapeHtml(value)}</strong></div>`).join('')}</div><div class="progress mt-14"><span style="width:${activationRate.toFixed(1)}%"></span></div></section>

  ${onboarding ? `<div class="sectiontitle" id="onboarding"><div><h2>Onboarding milestone funnel</h2><p>Members reaching each milestone within ${settings.activationWindowDays} days of joining.</p></div><a class="button small" href="/?guild=${guild.id}&view=controls#onboarding-role">Configure verified role</a></div><section class="panel"><div class="funnel">${[
    ['Joined', onboarding.joined],
    ...(onboarding.verified === null ? [] : [[guild.roles.cache.get(onboarding.roleId)?.name ?? 'Verified', onboarding.verified]]),
    ['First message', onboarding.firstMessage],
    ['First voice', onboarding.firstVoice],
    ['Retained D7', onboarding.retainedD7],
  ].map(([label, value], index, steps) => `<div class="funnelstep" data-tooltip="${escapeHtml(`${label}\n${value} members${index ? `\n${steps[index - 1][1] ? ((value / steps[index - 1][1]) * 100).toFixed(1) : '0.0'}% of previous milestone` : ''}`)}"><span class="muted">${escapeHtml(label)}</span><strong>${value}</strong></div>`).join('')}</div><p class="forecastnote mt-14">Milestones are independently measured within the activation window; members may reach voice before sending a message.</p></section>` : ''}

  <div class="sectiontitle" id="cohorts"><div><h2>Cohort performance</h2><p>Activation and D7 retention by join week.</p></div></div>
  <section class="kpitables">
    <article class="panel">
      <div class="panelhead"><div><h2>Join cohorts</h2><span class="muted">Darker bars indicate a stronger conversion rate</span></div></div>
      ${report.cohorts.length ? `<div class="cohorthead"><span>Week</span><span>Activation</span><span>D7 retained</span></div><div class="cohortchart">${report.cohorts.map((cohort) => `<div class="cohortrow"><span>${escapeHtml(cohort.weekStart.slice(5))}</span><div class="cohortcell"><i style="width:${clampPercent(cohort.activationRate).toFixed(1)}%"></i><b>${formatPercent(cohort.activationRate)}</b></div><div class="cohortcell retained"><i style="width:${clampPercent(cohort.d7Rate).toFixed(1)}%"></i><b>${formatPercent(cohort.d7Rate)}</b></div></div>`).join('')}</div>` : '<p class="muted">No join cohorts in this period.</p>'}
    </article>
    <article class="panel">
      <div class="panelhead"><div><h2>Participation quality</h2><span class="muted">Depth and concentration</span></div></div>
      <div class="qualitygrid">
        <div class="qualitymetric"><span>Messages / active</span><strong>${report.engagement.messagesPerActiveMember.toFixed(1)}</strong></div>
        <div class="qualitymetric"><span>Meaningful share</span><strong>${formatPercent(meaningfulShare)}</strong></div>
        <div class="qualitymetric"><span>Top 10% share</span><strong>${formatPercent(report.engagement.contributorConcentration)}</strong></div>
        <div class="qualitymetric"><span>Avg active days</span><strong>${report.engagement.averageActiveDays.toFixed(1)}</strong></div>
      </div>
      <div class="panelhead mt-14"><div><h2>At-risk members</h2><span class="muted">Highest inactivity first</span></div><a class="button small" href="/api/guild/${guild.id}/kpi-members.csv?segment=atRisk">Export</a></div>
      ${atRisk.slice(0, 5).map((member) => `<div class="rank"><span class="ranktext">${escapeHtml(guild.members.cache.get(member.userId)?.displayName ?? member.userId)}</span><span class="value">${member.inactiveDays}d</span></div>`).join('') || '<p class="muted">No members are currently at risk.</p>'}
    </article>
  </section>

  <section class="kpitables" id="reports">
    <article class="panel">
      <div class="panelhead"><div><h2>Archived weekly reports</h2><span class="muted">Immutable snapshots created by the bot</span></div></div>
      ${weekly.map((snapshot) => `<div class="rank"><span class="ranktext">${escapeHtml(snapshot.weekStart)} to ${escapeHtml(snapshot.weekEnd)}</span><span class="value"><a class="button small" href="/api/guild/${guild.id}/weekly/${snapshot.weekStart}.json">JSON</a></span></div>`).join('') || '<p class="muted">The first snapshot is created after the bot restarts on this release.</p>'}
    </article>
    <article class="panel" id="definitions">
      <div class="panelhead"><div><h2>KPI definitions</h2><span class="muted">Changes affect future calculations, not stored activity.</span></div></div>
      <form method="post" action="/action">
        <input type="hidden" name="guild" value="${guild.id}">
        <input type="hidden" name="action" value="kpi_settings">
        <input type="hidden" name="returnView" value="kpis">
        <div class="definition">
          ${[
            ['activationWindowDays', 'Activation days', settings.activationWindowDays, 1, 30],
            ['meaningfulMinActiveDays', 'Minimum active days', settings.meaningfulMinActiveDays, 1, 30],
            ['meaningfulMinMessages', 'Minimum messages', settings.meaningfulMinMessages, 1, 10000],
            ['meaningfulMinVoiceMinutes', 'Minimum voice minutes', settings.meaningfulMinVoiceMinutes, 1, 10000],
            ['activeWindowDays', 'Active through day', settings.activeWindowDays, 1, 90],
            ['atRiskAfterDays', 'At-risk through day', settings.atRiskAfterDays, 2, 180],
            ['churnedAfterDays', 'Churn after day', settings.churnedAfterDays, 3, 365],
            ['alertDropPercent', 'Decline alert %', settings.alertDropPercent, 1, 100],
          ].map(([name, label, value, min, max]) => `<div class="field"><label>${label}</label><input class="input" type="number" name="${name}" value="${value}" min="${min}" max="${max}" required></div>`).join('')}
        </div>
        <button class="button primary mt-14">Save KPI definitions</button>
      </form>
    </article>
  </section>`;
  return shell({
    guilds,
    guild,
    view: 'kpis',
    title: 'Community KPIs',
    subtitle: 'Deep analysis across engagement, growth, retention, and lifecycle health',
    body,
    actions,
    days,
  });
}

export function renderMembers(client, store, selectedGuildId, params) {
  const { guilds, guild } = selectedGuild(client, selectedGuildId);
  if (!guild) return '<h1>No Discord servers are connected yet.</h1>';
  const pageSize = [25, 50, 100].includes(Number(params.get('pageSize'))) ? Number(params.get('pageSize')) : 25;
  let page = Math.max(1, Number(params.get('page')) || 1);
  const query = (params.get('q') ?? '').trim();
  const sort = params.get('sort') ?? 'messages';
  const canUseDatabasePage = !query
    && sort !== 'name'
    && typeof store.listMemberProfilesPage === 'function';
  let pageResult = canUseDatabasePage
    ? store.listMemberProfilesPage(guild.id, {
      limit: pageSize,
      offset: (page - 1) * pageSize,
      role: params.get('role') ?? '',
      state: params.get('state') ?? 'all',
      minMessages: params.get('minMessages') ?? 0,
      lastSince: Number(params.get('lastDays'))
        ? new Date(Date.now() - Number(params.get('lastDays')) * 86_400_000)
        : null,
      sort,
      direction: params.get('direction') === 'asc' ? 'asc' : 'desc',
    })
    : null;
  if (pageResult && !pageResult.rows.length && pageResult.total && page > 1) {
    page = Math.max(1, Math.ceil(pageResult.total / pageSize));
    pageResult = store.listMemberProfilesPage(guild.id, {
      limit: pageSize,
      offset: (page - 1) * pageSize,
      role: params.get('role') ?? '',
      state: params.get('state') ?? 'all',
      minMessages: params.get('minMessages') ?? 0,
      lastSince: Number(params.get('lastDays'))
        ? new Date(Date.now() - Number(params.get('lastDays')) * 86_400_000)
        : null,
      sort,
      direction: params.get('direction') === 'asc' ? 'asc' : 'desc',
    });
  }
  const rows = pageResult
    ? pageResult.rows.map((profile) => ({
      ...profile,
      name: guild.members.cache.get(profile.userId)?.displayName ?? profile.userId,
      roleNames: profile.currentRoles.map((id) => guild.roles?.cache.get(id)?.name ?? id),
    }))
    : getMemberRows(guild, store, params);
  const matchingRecords = pageResult?.total ?? rows.length;
  const pageRows = pageResult
    ? rows
    : rows.slice((page - 1) * pageSize, page * pageSize);
  const totalPages = Math.max(1, Math.ceil(matchingRecords / pageSize));
  const hasMemberFilters = ['q', 'role', 'state', 'minMessages', 'lastDays', 'sort', 'direction']
    .some((key) => params.has(key));
  const body = `<nav class="viewtabs" aria-label="Member quick views"><a class="${hasMemberFilters ? '' : 'active'}" href="/?guild=${guild.id}&view=members">All members</a><a href="/?guild=${guild.id}&view=audiences">Audience Builder</a><a href="/?guild=${guild.id}&view=members&state=active&lastDays=7">Active · 7d</a><a href="/?guild=${guild.id}&view=members&state=active&lastDays=30">Active · 30d</a><a href="/?guild=${guild.id}&view=members&minMessages=100&sort=messages">Top contributors</a><a href="/?guild=${guild.id}&view=members&state=left">Departed</a><a href="/?guild=${guild.id}&view=kpis#lifecycle">Lifecycle segments</a></nav>
  <form class="panel filters" method="get"><input type="hidden" name="guild" value="${guild.id}"><input type="hidden" name="view" value="members"><div class="field"><label>Search members</label><input class="input" name="q" value="${escapeHtml(params.get('q') ?? '')}" placeholder="Name or Discord ID"></div><div class="field"><label>Role</label><select class="select" name="role"><option value="">All roles</option>${[...guild.roles.cache.values()].filter((role) => role.id !== guild.id).map((role) => `<option value="${role.id}" ${params.get('role') === role.id ? 'selected' : ''}>${escapeHtml(role.name)}</option>`).join('')}</select></div><div class="field"><label>Membership</label><select class="select" name="state">${[['all', 'All'], ['active', 'Active'], ['left', 'Left']].map(([value, label]) => `<option value="${value}" ${params.get('state') === value ? 'selected' : ''}>${label}</option>`).join('')}</select></div><div class="field"><label>Minimum messages</label><input class="input" type="number" min="0" name="minMessages" value="${escapeHtml(params.get('minMessages') ?? '')}"></div><div class="field"><label>Active within days</label><input class="input" type="number" min="1" name="lastDays" value="${escapeHtml(params.get('lastDays') ?? '')}"></div><div class="field"><label>Sort by</label><select class="select" name="sort">${[['messages', 'Messages'], ['name', 'Name'], ['joined', 'First seen'], ['lastMessage', 'Last message'], ['channels', 'Channels']].map(([value, label]) => `<option value="${value}" ${params.get('sort') === value ? 'selected' : ''}>${label}</option>`).join('')}</select></div><div class="field"><label>Direction</label><select class="select" name="direction"><option value="desc">Descending</option><option value="asc" ${params.get('direction') === 'asc' ? 'selected' : ''}>Ascending</option></select></div><div class="field"><label>Rows per page</label><select class="select" name="pageSize">${[25,50,100].map((value) => `<option value="${value}" ${pageSize === value ? 'selected' : ''}>${value}</option>`).join('')}</select></div><div class="filteractions"><button class="button primary">Apply filters</button><a class="button" href="/?guild=${guild.id}&view=members">Reset</a></div></form>
  <section class="panel tablepanel"><div class="panelhead"><div><h2>Member directory</h2><span class="muted">${matchingRecords} matching records</span></div><a class="button small" href="/api/guild/${guild.id}/members.csv?${params}">Export CSV</a></div><div class="tablewrap"><table><thead><tr><th>Member</th><th>First seen</th><th>Last message</th><th>Messages</th><th>Channels</th><th>Roles</th><th>Status</th></tr></thead><tbody>${pageRows.map((row) => `<tr><td><a class="memberrow memberlink" href="/?guild=${guild.id}&view=member&member=${encodeURIComponent(row.userId)}&days=30">${memberAvatar(guild.members.cache.get(row.userId), row.name)}<span class="membername">${escapeHtml(row.name)}<span class="muted memberid">${escapeHtml(row.userId)}</span></span></a></td><td>${escapeHtml(formatDate(row.firstSeen, 'Before tracking'))}</td><td>${escapeHtml(formatDate(row.lastMessageAt, 'No message'))}</td><td class="value">${row.messageCount.toLocaleString()}</td><td class="value">${row.channelCount ?? row.channelsPostedIn.length}</td><td>${row.roleNames.map((name) => `<span class="rolepill">${escapeHtml(name)}</span>`).join('') || '<span class="muted">None</span>'}</td><td><span class="tag ${row.leftAt ? 'warn' : 'good'}">${row.leftAt ? 'Left' : 'Active'}</span></td></tr>`).join('') || '<tr><td colspan="7" class="empty">No members match these filters.</td></tr>'}</tbody></table></div><div class="pager"><a class="button small" href="${withBase(params, { page: Math.max(1, page - 1) })}">Previous</a><span class="muted">Page ${Math.min(page, totalPages)} of ${totalPages}</span><a class="button small" href="${withBase(params, { page: Math.min(totalPages, page + 1) })}">Next</a></div></section>`;
  return shell({ guilds, guild, view: 'members', title: 'Member Explorer', subtitle: 'Filter, sort, inspect, and export persistent member data', body });
}

const audienceInputValue = (value) => escapeHtml(value ?? '');

function audienceSimplePeriodFields(prefix, period) {
  return `<div class="audiencefields audiencefields-simple">
    <div class="field"><label>From</label><input class="input" type="date" name="${prefix}From" value="${period.from}" required></div>
    <div class="field"><label>To</label><input class="input" type="date" name="${prefix}To" value="${period.to}" required></div>
    <div class="field"><label>Minimum messages</label><input class="input" type="number" min="0" name="${prefix}MinMessages" value="${audienceInputValue(period.minMessages)}" placeholder="No minimum"></div>
    <div class="field"><label>Maximum messages</label><input class="input" type="number" min="0" name="${prefix}MaxMessages" value="${audienceInputValue(period.maxMessages)}" placeholder="No maximum"></div>
  </div>`;
}

function audienceAdvancedPeriodFields(prefix, period) {
  return `<div class="audiencefields audienceadvanced">
    <div class="field"><label>Minimum voice minutes</label><input class="input" type="number" min="0" step="0.1" name="${prefix}MinVoiceMinutes" value="${audienceInputValue(period.minVoiceMinutes)}" placeholder="No minimum"></div>
    <div class="field"><label>Maximum voice minutes</label><input class="input" type="number" min="0" step="0.1" name="${prefix}MaxVoiceMinutes" value="${audienceInputValue(period.maxVoiceMinutes)}" placeholder="No maximum"></div>
    <div class="field"><label>Minimum active days</label><input class="input" type="number" min="0" name="${prefix}MinActiveDays" value="${audienceInputValue(period.minActiveDays)}" placeholder="No minimum"></div>
    <div class="field"><label>Maximum active days</label><input class="input" type="number" min="0" name="${prefix}MaxActiveDays" value="${audienceInputValue(period.maxActiveDays)}" placeholder="No maximum"></div>
  </div>`;
}

const audienceGoalHref = (guildId, goalKey) => {
  const params = audienceQueryParams(audiencePresetQuery(goalKey), { includePaging: true });
  params.set('guild', guildId);
  params.set('view', 'audiences');
  params.set('mode', 'simple');
  params.set('goal', goalKey);
  return `/?${params}`;
};

function audienceLogic(query, goal) {
  const conditions = [];
  const addPeriod = (label, period) => {
    conditions.push(`${label}: ${period.from} to ${period.to}`);
    if (period.minMessages !== null) conditions.push(`${label} messages ≥ ${period.minMessages}`);
    if (period.maxMessages !== null) conditions.push(`${label} messages ≤ ${period.maxMessages}`);
    if (period.minVoiceMinutes !== null) {
      conditions.push(`${label} voice ≥ ${period.minVoiceMinutes} min`);
    }
    if (period.maxVoiceMinutes !== null) {
      conditions.push(`${label} voice ≤ ${period.maxVoiceMinutes} min`);
    }
    if (period.minActiveDays !== null) {
      conditions.push(`${label} active days ≥ ${period.minActiveDays}`);
    }
    if (period.maxActiveDays !== null) {
      conditions.push(`${label} active days ≤ ${period.maxActiveDays}`);
    }
  };
  if (goal.periods === 'compare') {
    addPeriod('Earlier', query.periodA);
    addPeriod('Recent', query.periodB);
    if (query.comparison.minBPercentOfA !== null) {
      conditions.push(`Recent messages ≥ ${query.comparison.minBPercentOfA}% of earlier`);
    }
    if (query.comparison.maxBPercentOfA !== null) {
      conditions.push(`Recent messages ≤ ${query.comparison.maxBPercentOfA}% of earlier`);
    }
  } else {
    addPeriod(goal.periods === 'cohort' ? 'Join/activity period' : 'Selected period', query.periodB);
  }
  if (query.member.joinedFrom) conditions.push(`Joined on or after ${query.member.joinedFrom}`);
  if (query.member.joinedTo) conditions.push(`Joined on or before ${query.member.joinedTo}`);
  if (query.member.role) conditions.push('Has selected current role');
  conditions.push({
    active: 'Current members only',
    left: 'Members who left only',
    all: 'Any membership state',
  }[query.member.state]);
  return conditions;
}

function audienceGoalOptions(guildId, selectedGoal) {
  const groups = new Map();
  for (const goal of Object.values(AUDIENCE_GOALS)) {
    const options = groups.get(goal.group) ?? [];
    options.push(goal);
    groups.set(goal.group, options);
  }
  return [...groups.entries()].map(([group, goals]) => (
    `<optgroup label="${escapeHtml(group)}">${goals.map((goal) => (
      `<option value="${escapeHtml(audienceGoalHref(guildId, goal.key))}" ${selectedGoal.key === goal.key ? 'selected' : ''}>${escapeHtml(goal.label)}</option>`
    )).join('')}</optgroup>`
  )).join('');
}

function audienceSortOptions(query, goal) {
  const options = goal.periods === 'compare'
    ? [
      ['aMessages', 'Earlier-period messages'],
      ['bMessages', 'Recent-period messages'],
      ['messageChange', 'Message change'],
      ['aVoice', 'Earlier-period voice'],
      ['bVoice', 'Recent-period voice'],
      ['aActiveDays', 'Earlier-period active days'],
      ['bActiveDays', 'Recent-period active days'],
      ['lastMessage', 'Last message'],
      ['joined', 'Join date'],
      ['lifetimeMessages', 'Lifetime messages'],
    ]
    : [
      ['bMessages', 'Selected-period messages'],
      ['bVoice', 'Selected-period voice'],
      ['bActiveDays', 'Selected-period active days'],
      ['lastMessage', 'Last message'],
      ['joined', 'Join date'],
      ['lifetimeMessages', 'Lifetime messages'],
    ];
  return options.map(([value, label]) => (
    `<option value="${value}" ${query.sort === value ? 'selected' : ''}>${label}</option>`
  )).join('');
}

const audiencePeriodMetric = (period) => (
  `<strong class="value">${period.messages.toLocaleString()} messages</strong><small class="muted">${(period.voiceSeconds / 60).toFixed(1)} voice min · ${period.activeDays} active days</small>`
);

export function renderAudiences(client, store, selectedGuildId, params) {
  const { guilds, guild } = selectedGuild(client, selectedGuildId);
  if (!guild) return '<h1>No Discord servers are connected yet.</h1>';
  let result = resolveAudienceRows(guild, store, params);
  let totalPages = Math.max(1, Math.ceil(result.total / result.query.limit));
  if (result.page > totalPages) {
    const adjusted = new URLSearchParams(params);
    adjusted.set('page', String(totalPages));
    result = resolveAudienceRows(guild, store, adjusted);
    totalPages = Math.max(1, Math.ceil(result.total / result.query.limit));
  }
  const { query, rows } = result;
  const mode = params.get('mode') === 'advanced' ? 'advanced' : 'simple';
  const goal = audienceGoalFromParams(params);
  const comparison = goal.periods === 'compare';
  const canonical = audienceQueryParams(query, { includePaging: true });
  canonical.set('guild', guild.id);
  canonical.set('view', 'audiences');
  canonical.set('mode', mode);
  canonical.set('goal', goal.key);
  const exportParams = audienceQueryParams(query, { includePaging: false });
  exportParams.set('goal', goal.key);
  const roleOptions = [...guild.roles.cache.values()]
    .filter((role) => role.id !== guild.id)
    .map((role) => `<option value="${role.id}" ${query.member.role === role.id ? 'selected' : ''}>${escapeHtml(role.name)}</option>`)
    .join('');
  const changeLabel = (row) => {
    if (row.messageChangePercent === null) return '<span class="tag good">New activity</span>';
    const value = row.messageChangePercent;
    const sign = value > 0 ? '+' : '';
    const state = value < 0 ? 'warn' : value > 0 ? 'good' : '';
    return `<span class="tag ${state}">${sign}${value.toFixed(1)}%</span><small class="muted">${row.messageChange >= 0 ? '+' : ''}${row.messageChange} messages</small>`;
  };
  const logic = audienceLogic(query, goal);
  const periodLabel = goal.periods === 'cohort' ? 'Join and activity period' : 'Selected period';
  const periodHelp = goal.periods === 'cohort'
    ? 'Members must join during this range'
    : 'Activity is measured only in this range';
  const stepCount = comparison ? 'three' : 'two';
  const shapeLabel = comparison
    ? 'Two-period comparison'
    : goal.periods === 'cohort' ? 'Join cohort' : 'One selected period';
  const resultsSummary = comparison
    ? `${query.periodA.from}–${query.periodA.to} compared with ${query.periodB.from}–${query.periodB.to}`
    : `${query.periodB.from}–${query.periodB.to}`;
  const resultHeaders = comparison
    ? '<th>Member</th><th>Earlier period</th><th>Recent period</th><th>Message change</th><th>Last message</th><th>Roles</th><th>Status</th>'
    : `<th>Member</th><th>${periodLabel}</th><th>Last message</th><th>Roles</th><th>Status</th>`;
  const resultRows = rows.map((row) => `<tr>
      <td><a class="memberrow memberlink" href="/?guild=${guild.id}&view=member&member=${encodeURIComponent(row.userId)}&days=30">${memberAvatar(guild.members.cache.get(row.userId), row.name)}<span class="membername">${escapeHtml(row.name)}<span class="muted memberid">${escapeHtml(row.userId)}</span></span></a></td>
      ${comparison ? `<td>${audiencePeriodMetric(row.periodA)}</td>` : ''}
      <td>${audiencePeriodMetric(row.periodB)}</td>
      ${comparison ? `<td><span class="audiencedelta">${changeLabel(row)}</span></td>` : ''}
      <td>${escapeHtml(formatDate(row.lastMessageAt, 'No message'))}<small class="muted">${row.daysSilent === null ? 'No recorded message' : `${row.daysSilent} days silent`}</small></td>
      <td>${row.roleNames.map((name) => `<span class="rolepill">${escapeHtml(name)}</span>`).join('') || '<span class="muted">None</span>'}</td>
      <td><span class="tag ${row.leftAt ? 'warn' : 'good'}">${row.leftAt ? 'Left' : 'Current'}</span></td>
    </tr>`).join('');
  const body = `
  <nav class="viewtabs" aria-label="Member data views"><a href="/?guild=${guild.id}&view=members">Member directory</a><a class="active" href="/?guild=${guild.id}&view=audiences">Audience Builder</a><a href="/?guild=${guild.id}&view=kpis#lifecycle">Lifecycle segments</a></nav>
  <section class="panel audienceintro"><div><div class="audienceshapeline"><span class="tag">${shapeLabel}</span></div><h2>Build an audience in ${stepCount} steps</h2><p class="muted">${escapeHtml(goal.description)}</p></div><div class="audiencetoolbar"><label class="field audiencegoal"><span>Start with a goal</span><select class="select" onchange="location.href=this.value">${audienceGoalOptions(guild.id, goal)}</select></label><div class="audiencemodes" role="group" aria-label="Audience Builder mode"><button type="button" data-audience-mode-button="simple" aria-pressed="${mode === 'simple'}" class="${mode === 'simple' ? 'active' : ''}">Simple</button><button type="button" data-audience-mode-button="advanced" aria-pressed="${mode === 'advanced'}" class="${mode === 'advanced' ? 'active' : ''}">Advanced</button></div></div></section>
  <form class="panel audiencebuilder" method="get" data-audience-builder data-mode="${mode}" data-periods="${goal.periods}">
    <input type="hidden" name="guild" value="${guild.id}">
    <input type="hidden" name="view" value="audiences">
    <input type="hidden" name="goal" value="${goal.key}">
    <input type="hidden" name="mode" value="${mode}" data-audience-mode-input>
    <div class="audienceperiods">
      <fieldset class="audienceperiod audiencecomparisonperiod"><legend><strong>1. Earlier period</strong><span>Establishes the baseline</span></legend>${audienceSimplePeriodFields('a', query.periodA)}${audienceAdvancedPeriodFields('a', query.periodA)}</fieldset>
      <fieldset class="audienceperiod"><legend><strong>${comparison ? '2. Recent period' : `1. ${periodLabel}`}</strong><span>${comparison ? 'Compared with the baseline' : periodHelp}</span></legend>${audienceSimplePeriodFields('b', query.periodB)}${audienceAdvancedPeriodFields('b', query.periodB)}</fieldset>
    </div>
    <div class="audienceprimaryfilters"><div class="field"><label>${comparison ? '3' : '2'}. Who should be included?</label><select class="select" name="state">${[['all', 'All members'], ['active', 'Current members'], ['left', 'Members who left']].map(([value, label]) => `<option value="${value}" ${query.member.state === value ? 'selected' : ''}>${label}</option>`).join('')}</select></div><div class="audiencesimplenote"><strong>${shapeLabel}</strong><span>${escapeHtml(goal.description)}</span></div></div>
    <section class="audienceadvanced audienceadvancedpanel">
      <div class="sectiontitle audience-section-title"><div><h2>Advanced activity and member filters</h2><p>Use these only when the message-based query is not specific enough.</p></div></div>
      <div class="audiencefilters">
      <div class="field"><label>Current role</label><select class="select" name="role"><option value="">Any role</option>${roleOptions}</select></div>
      <div class="field audiencejoinfilter"><label>Joined from</label><input class="input" type="date" name="joinedFrom" value="${audienceInputValue(query.member.joinedFrom)}"></div>
      <div class="field audiencejoinfilter"><label>Joined to</label><input class="input" type="date" name="joinedTo" value="${audienceInputValue(query.member.joinedTo)}"></div>
      <div class="field audiencecomparisononly"><label>Minimum recent vs earlier (%)</label><input class="input" type="number" min="0" step="0.1" name="minBPercentOfA" value="${audienceInputValue(query.comparison.minBPercentOfA)}" placeholder="No minimum"></div>
      <div class="field audiencecomparisononly"><label>Maximum recent vs earlier (%)</label><input class="input" type="number" min="0" step="0.1" name="maxBPercentOfA" value="${audienceInputValue(query.comparison.maxBPercentOfA)}" placeholder="No maximum"></div>
      <div class="field"><label>Sort by</label><select class="select" name="sort">${audienceSortOptions(query, goal)}</select></div>
      <div class="field"><label>Direction</label><select class="select" name="direction"><option value="desc">Descending</option><option value="asc" ${query.direction === 'asc' ? 'selected' : ''}>Ascending</option></select></div>
      <div class="field"><label>Rows per page</label><select class="select" name="pageSize">${[25, 50, 100].map((value) => `<option value="${value}" ${query.limit === value ? 'selected' : ''}>${value}</option>`).join('')}</select></div>
      </div>
    </section>
    <div class="audiencelogic"><strong>Current query</strong><div>${logic.map((condition) => `<span>${escapeHtml(condition)}</span>`).join('')}</div></div>
    <div class="row audienceactions"><button class="button primary">Build audience</button><a class="button" href="/?guild=${guild.id}&view=audiences">Reset</a><span class="muted">${comparison ? 'Consistency and percentage change require an earlier baseline. Percentage comparisons exclude zero-message baselines.' : goal.periods === 'cohort' ? 'Join dates automatically follow the selected period.' : 'Zero includes members with no messages in the selected period.'}</span></div>
  </form>
  <section class="panel tablepanel audience-results">
    <div class="panelhead"><div><h2>Audience results</h2><span class="muted">${result.total.toLocaleString()} matching members · ${resultsSummary}</span></div><div class="row"><a class="button small" href="/api/guild/${guild.id}/audience.csv?${exportParams}">Export CSV</a><a class="button small" href="/api/guild/${guild.id}/audience.json?${exportParams}">Export JSON</a></div></div>
    <div class="tablewrap"><table class="audiencetable" data-periods="${goal.periods}"><thead><tr>${resultHeaders}</tr></thead><tbody>${resultRows || `<tr><td colspan="${comparison ? 7 : 5}" class="empty">No members match every condition. Try relaxing a threshold or choosing another goal.</td></tr>`}</tbody></table></div>
    <div class="pager"><a class="button small" href="${withBase(canonical, { page: Math.max(1, result.page - 1) })}">Previous</a><span class="muted">Page ${Math.min(result.page, totalPages)} of ${totalPages}</span><a class="button small" href="${withBase(canonical, { page: Math.min(totalPages, result.page + 1) })}">Next</a></div>
  </section>`;
  return shell({
    guilds,
    guild,
    view: 'audiences',
    title: 'Audience Builder',
    subtitle: 'Build and export member cohorts with the right time model for each goal',
    body,
  });
}

const formatNumber = (value, digits = 0) => (
  value === null || value === undefined || !Number.isFinite(Number(value))
    ? '—'
    : Number(value).toLocaleString('en-GB', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    })
);

const formatUtcHour = (hour) => (
  hour === null || hour === undefined
    ? 'Not enough data'
    : `${String(hour).padStart(2, '0')}:00–${String((hour + 1) % 24).padStart(2, '0')}:00 UTC`
);

export function renderMember(
  client,
  store,
  selectedGuildId,
  memberId,
  days = 30,
  {
    reviewEnabled = false,
    reviewRetentionHours = 0,
  } = {},
) {
  const { guilds, guild } = selectedGuild(client, selectedGuildId);
  if (!guild) return '<h1>No Discord servers are connected yet.</h1>';
  const selectedDays = [7, 30, 90, 365].includes(Number(days)) ? Number(days) : 30;
  const analytics = store.getMemberAnalytics?.(guild.id, memberId, selectedDays);
  if (!analytics) {
    return shell({
      guilds,
      guild,
      view: 'members',
      title: 'Member not found',
      subtitle: 'This member has no persistent profile in Pulseboard',
      body: `<section class="panel"><a class="button small" href="/?guild=${guild.id}&view=members">← Back to members</a><p class="profileempty">The profile may have been removed, expired under retention rules, or never tracked.</p></section>`,
    });
  }
  const member = guild.members.cache.get(memberId);
  const user = member?.user;
  const name = member?.displayName ?? user?.globalName ?? user?.username ?? memberId;
  const username = user?.tag ?? user?.username ?? memberId;
  const joinedAt = member?.joinedAt ?? analytics.firstSeen;
  const accountCreatedAt = user?.createdAt ?? null;
  const presence = member?.presence?.status ?? 'unavailable';
  const currentRoles = analytics.currentRoles
    .map((roleId) => guild.roles?.cache.get(roleId)?.name ?? roleId);
  const maxMessages = Math.max(1, ...analytics.daily.map((row) => row.messages));
  const maxVoice = Math.max(1, ...analytics.daily.map((row) => row.voiceSeconds));
  const maxHour = Math.max(
    1,
    ...analytics.hours.map((row) => row.messages + (row.voiceSeconds / 60)),
  );
  const peakCombinedHour = [...analytics.hours]
    .sort((left, right) => (
      right.messages + (right.voiceSeconds / 60)
      - left.messages - (left.voiceSeconds / 60)
    ))[0];
  const hasHourlyData = analytics.hours.some((row) => row.messages || row.voiceSeconds);
  const activeRate = analytics.period.days
    ? (analytics.totals.activeDays / analytics.period.days) * 100
    : 0;
  const content = analytics.content;
  const topicLabels = new Map(
    (store.listTopicDefinitions?.(guild.id, { includeDisabled: true }) ?? [])
      .map((topic) => [topic.key, topic.label]),
  );
  const contentInsights = !content?.analyzedMessages
    ? `<section class="panel"><div class="panelhead"><div><h2>Content insights</h2><span class="muted">Local heuristics · no LLM or external API</span></div></div><p class="profileempty">Member-level content aggregates begin with this release. New analyzed messages will populate sentiment, topics, and review signals.</p></section>`
    : !content.hasSufficientSample
      ? `<section class="panel"><div class="panelhead"><div><h2>Content insights</h2><span class="muted">Local heuristics · no LLM or external API</span></div><span class="tag">${content.analyzedMessages}/${content.minimumSample} analyzed</span></div><p class="profileempty">Pulseboard needs ${content.minimumSample - content.analyzedMessages} more analyzed ${content.minimumSample - content.analyzedMessages === 1 ? 'message' : 'messages'} before showing member-level interpretations.</p><div class="sampleprogress" aria-label="${content.analyzedMessages} of ${content.minimumSample} required messages"><span style="width:${Math.min(100, (content.analyzedMessages / content.minimumSample) * 100).toFixed(1)}%"></span></div><p class="coveragenote">Counts are withheld at small sample sizes to reduce unfair conclusions from isolated messages.</p></section>`
      : `<section class="panel"><div class="panelhead"><div><h2>Content insights</h2><span class="muted">${content.analyzedMessages} messages analyzed · local heuristic rules</span></div><span class="tag">v${content.analysisVersion}</span></div><div class="contentinsightgrid">
        <div class="contentinsightcolumn"><h3>Sentiment mix</h3><strong class="hero-value">${escapeHtml(content.sentiment.dominant ?? 'Undetermined')}</strong><span class="muted">Dominant classified sentiment</span><div class="sentimentbar" aria-label="Sentiment distribution"><span class="positive" style="width:${content.sentiment.positivePercent.toFixed(1)}%"></span><span class="neutral" style="width:${content.sentiment.neutralPercent.toFixed(1)}%"></span><span class="negative" style="width:${content.sentiment.negativePercent.toFixed(1)}%"></span></div><div class="sentimentlegend"><span class="positive"><i></i>${formatPercent(content.sentiment.positivePercent, 1)} positive</span><span><i></i>${formatPercent(content.sentiment.neutralPercent, 1)} neutral</span><span class="negative"><i></i>${formatPercent(content.sentiment.negativePercent, 1)} negative</span></div><div class="profilelist mt-10"><div class="rank"><span class="ranktext">Recent trend</span><strong class="value">${content.sentiment.trend === 'insufficient' ? 'Not enough data' : escapeHtml(content.sentiment.trend)}</strong></div><div class="rank"><span class="ranktext">Classification confidence</span><strong class="value">${formatPercent(content.classificationPercent, 1)}</strong></div><div class="rank"><span class="ranktext">Analysis coverage</span><strong class="value">${formatPercent(content.coveragePercent, 1)}</strong></div></div></div>
        <div class="contentinsightcolumn"><h3>Signals for review</h3><div class="signalgrid">${[
          ['Profanity', content.signals.profanity],
          ['FUD-like language', content.signals.fud],
          ['Spam patterns', content.signals.spam],
          ['Scam solicitation', content.signals.scam],
        ].map(([label, count]) => `<div class="signalitem"><span>${label}</span><strong>${count}</strong><small class="muted">${formatPercent((count / content.analyzedMessages) * 100, 1)}</small></div>`).join('')}</div><p class="coveragenote">These are phrase matches for human review—not moderation findings or permanent labels.</p></div>
        <div class="contentinsightcolumn"><h3>Topics and intent</h3><div class="topicchips">${content.topics.slice(0, 6).map((topic) => `<span class="rolepill">${escapeHtml(topicLabels.get(topic.key) ?? topic.key)} · ${topic.messages}</span>`).join('') || '<span class="muted">No configured topics matched.</span>'}</div><div class="profilelist"><div class="rank"><span class="ranktext">Questions</span><strong class="value">${content.intent.questions}</strong></div><div class="rank"><span class="ranktext">Issues described</span><strong class="value">${content.intent.issues}</strong></div><div class="rank"><span class="ranktext">Resolutions described</span><strong class="value">${content.intent.resolutions}</strong></div><div class="rank"><span class="ranktext">Undetermined language</span><strong class="value">${content.undeterminedMessages}</strong></div></div></div>
      </div></section>`;
  const reviewPanel = reviewEnabled
    ? `<details class="reviewdetails" id="content-review" data-review-panel data-endpoint="/api/guild/${guild.id}/member/${encodeURIComponent(memberId)}/review-evidence"><summary><span class="reviewsummarycopy">Why was this member classified this way?<small>Loads encrypted recent message evidence only when opened · deleted within ${reviewRetentionHours}h</small></span></summary><div class="reviewresults reviewstatus" data-review-results>Open this section to load recent evidence and rule explanations.</div></details>`
    : '';
  const actions = `<form class="row" method="get"><input type="hidden" name="guild" value="${guild.id}"><input type="hidden" name="view" value="member"><input type="hidden" name="member" value="${escapeHtml(memberId)}"><label class="field"><span class="muted">Period</span><select class="select" name="days" onchange="this.form.submit()">${[7, 30, 90, 365].map((value) => `<option value="${value}" ${selectedDays === value ? 'selected' : ''}>${value} days</option>`).join('')}</select></label></form>`;
  const body = `
  <div class="row between"><a class="button small" href="/?guild=${guild.id}&view=members">← All members</a><span class="muted">${analytics.period.start} to ${analytics.period.end}</span></div>
  <section class="panel profilehero mt-14">
    <div class="profileidentity">${memberAvatar(member, name)}<div><h2>${escapeHtml(name)}</h2><p>${escapeHtml(username)} · ${escapeHtml(memberId)}</p><div class="profiletags"><span class="tag ${analytics.leftAt ? 'warn' : 'good'}">${analytics.leftAt ? 'Left server' : 'Current member'}</span>${user?.bot ? '<span class="tag">Bot account</span>' : '<span class="tag">Human account</span>'}<span class="tag">Presence: ${escapeHtml(presence)}</span></div></div></div>
    <div class="profilefacts"><div class="profilefact"><span>Server join date</span><strong>${escapeHtml(formatDate(joinedAt))}</strong></div><div class="profilefact"><span>Discord account created</span><strong>${escapeHtml(formatDate(accountCreatedAt))}</strong></div><div class="profilefact"><span>Last message</span><strong>${escapeHtml(formatDate(analytics.lastMessageAt, 'No message recorded'))}</strong></div><div class="profilefact"><span>Member state</span><strong>${analytics.leftAt ? `Left ${escapeHtml(formatDate(analytics.leftAt))}` : 'In server'}</strong></div></div>
  </section>
  <section class="membermetrics">
    <article class="membermetric"><span>Messages · period</span><strong>${formatNumber(analytics.totals.messages)}</strong><small>${formatNumber(analytics.averageMessagesPerActiveDay, 1)} per active day</small></article>
    <article class="membermetric"><span>Voice · period</span><strong>${formatNumber(analytics.totals.voiceSeconds / 60, 1)}m</strong><small>${formatNumber(analytics.averageVoiceSecondsPerActiveDay / 60, 1)}m per active day</small></article>
    <article class="membermetric"><span>Active days</span><strong>${analytics.totals.activeDays}</strong><small>${formatPercent(activeRate, 1)} of selected days</small></article>
    <article class="membermetric"><span>Longest streak</span><strong>${analytics.longestStreak}d</strong><small>Within selected period</small></article>
    <article class="membermetric"><span>Lifetime messages</span><strong>${formatNumber(analytics.messageCount)}</strong><small>Since Pulseboard began tracking</small></article>
    <article class="membermetric"><span>Tracked voice</span><strong>${formatNumber(analytics.retained.voiceSeconds / 60, 1)}m</strong><small>Within retained data</small></article>
  </section>
  ${contentInsights}
  ${reviewPanel}
  <section class="memberdetailgrid">
    <article class="panel"><div class="panelhead"><div><h2>Daily activity</h2><span class="muted">Messages and voice over ${selectedDays} days</span></div><div class="legend"><span class="legenditem"><i class="swatch"></i>Messages</span><span class="legenditem"><i class="swatch voice"></i>Voice</span></div></div><div class="memberchart">${analytics.daily.map((row) => `<div class="memberday" data-tooltip="${escapeHtml(`${row.date}\n${row.messages} messages\n${formatNumber(row.voiceSeconds / 60, 1)} voice minutes`)}"><span style="height:${Math.max(1, (row.messages / maxMessages) * 100).toFixed(1)}%"></span><span class="voice" style="height:${Math.max(1, (row.voiceSeconds / maxVoice) * 100).toFixed(1)}%"></span></div>`).join('')}</div><div class="hourlabels"><span>${analytics.period.start}</span><span>${analytics.period.end}</span></div></article>
    <article class="panel"><div class="panelhead"><div><h2>Activity pattern</h2><span class="muted">Privacy-safe aggregates</span></div></div><div class="profilelist"><div class="rank"><span class="ranktext">Peak messaging hour<small>${analytics.peakMessageHour ? `${analytics.peakMessageHour.messages} messages` : 'No hourly data yet'}</small></span><strong class="value">${formatUtcHour(analytics.peakMessageHour?.hour)}</strong></div><div class="rank"><span class="ranktext">Peak voice hour<small>${analytics.peakVoiceHour ? `${formatNumber(analytics.peakVoiceHour.voiceSeconds / 60, 1)} minutes` : 'No hourly data yet'}</small></span><strong class="value">${formatUtcHour(analytics.peakVoiceHour?.hour)}</strong></div><div class="rank"><span class="ranktext">Best message day</span><strong class="value">${analytics.bestMessageDay ? `${analytics.bestMessageDay.date} · ${analytics.bestMessageDay.messages}` : '—'}</strong></div><div class="rank"><span class="ranktext">Best voice day</span><strong class="value">${analytics.bestVoiceDay ? `${analytics.bestVoiceDay.date} · ${formatNumber(analytics.bestVoiceDay.voiceSeconds / 60, 1)}m` : '—'}</strong></div></div></article>
  </section>
  <section class="memberdetailgrid">
    <article class="panel"><div class="panelhead"><div><h2>Time of day</h2><span class="muted">Messages + voice minutes by UTC hour</span></div></div>${hasHourlyData ? `<div class="hourchart">${analytics.hours.map((row) => { const activity = row.messages + (row.voiceSeconds / 60); return `<div class="hourbar ${row.hour === peakCombinedHour.hour ? 'peak' : ''}" style="height:${Math.max(2, (activity / maxHour) * 100).toFixed(1)}%" data-tooltip="${escapeHtml(`${formatUtcHour(row.hour)}\n${row.messages} messages\n${formatNumber(row.voiceSeconds / 60, 1)} voice minutes`)}"></div>`; }).join('')}</div><div class="hourlabels"><span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>23:00 UTC</span></div>` : '<p class="profileempty">Hourly tracking starts with this release. New messages and voice activity will populate this chart automatically.</p>'}</article>
    <article class="panel"><div class="panelhead"><div><h2>Data coverage</h2><span class="muted">What the numbers represent</span></div></div><div class="profilelist"><div class="rank"><span class="ranktext">First retained activity day</span><strong class="value">${escapeHtml(analytics.retained.firstDate ?? '—')}</strong></div><div class="rank"><span class="ranktext">Latest retained activity day</span><strong class="value">${escapeHtml(analytics.retained.lastDate ?? '—')}</strong></div><div class="rank"><span class="ranktext">Rows with recorded activity</span><strong class="value">${analytics.retained.recordedDays}</strong></div><div class="rank"><span class="ranktext">Message days · selected</span><strong class="value">${analytics.totals.messageDays}</strong></div><div class="rank"><span class="ranktext">Voice days · selected</span><strong class="value">${analytics.totals.voiceDays}</strong></div></div><p class="coveragenote">Ordinary analytics store aggregates only. When review evidence is enabled, selected redacted excerpts are encrypted, loaded only on request, and automatically deleted after the configured short retention period.</p></article>
  </section>
  <section class="memberdetailgrid">
    <article class="panel"><div class="panelhead"><div><h2>Channel history</h2><span class="muted">${analytics.channels.length} channels posted in</span></div></div><div class="profilelist">${analytics.channels.slice(0, 25).map((channel) => `<div class="rank"><span class="ranktext">#${escapeHtml(guild.channels.cache.get(channel.channelId)?.name ?? channel.channelId)}<small>${escapeHtml(formatDate(channel.firstPostedAt))} → ${escapeHtml(formatDate(channel.lastPostedAt))}</small></span><strong class="value">${formatNumber(channel.messageCount)}</strong></div>`).join('') || '<p class="profileempty">No channel history recorded.</p>'}</div></article>
    <article class="panel"><div class="panelhead"><div><h2>Tracked activities</h2><span class="muted">Discord activity durations in this period</span></div></div><div class="profilelist">${analytics.activities.slice(0, 15).map((activity) => `<div class="rank"><span class="ranktext">${escapeHtml(activity.name)}</span><strong class="value">${escapeHtml(formatDuration(activity.seconds))}</strong></div>`).join('') || '<p class="profileempty">No activities recorded in this period.</p>'}</div></article>
  </section>
  <section class="memberdetailgrid">
    <article class="panel"><div class="panelhead"><div><h2>Current roles</h2><span class="muted">${currentRoles.length} assigned</span></div></div>${currentRoles.map((role) => `<span class="rolepill">${escapeHtml(role)}</span>`).join('') || '<p class="profileempty">No tracked roles.</p>'}</article>
    <article class="panel"><div class="panelhead"><div><h2>Role history</h2><span class="muted">${analytics.roleHistory.length} tracked changes</span></div></div><div class="profilelist">${[...analytics.roleHistory].reverse().slice(0, 25).map((entry) => `<div class="rank"><span class="ranktext">${escapeHtml(guild.roles?.cache.get(entry.roleId)?.name ?? entry.roleId)}<small>${escapeHtml(entry.source)}</small></span><strong class="value">${escapeHtml(formatDate(entry.grantedAt))}${entry.removedAt ? ` → ${escapeHtml(formatDate(entry.removedAt))}` : ' · current'}</strong></div>`).join('') || '<p class="profileempty">No role changes recorded.</p>'}</div></article>
  </section>`;
  return shell({
    guilds,
    guild,
    view: 'members',
    title: name,
    subtitle: 'Individual member activity and membership profile',
    body,
    actions,
    days: selectedDays,
  });
}

function renderChannelBreakdownRow(guild, id, value, range) {
  const channel = guild.channels.cache.get(id);
  const isVoiceChannel = channel?.isVoiceBased?.() === true
    || (!channel && value.voiceSeconds > 0);
  const activity = isVoiceChannel
    ? `${formatNumber(value.voiceSeconds / 60, 1)} voice min`
    : `${formatNumber(value.messages)} ${value.messages === 1 ? 'message' : 'messages'}`;
  return `<a class="rank" href="/?guild=${guild.id}&view=explore&channel=${id}&from=${range.start}&to=${range.end}"><span class="ranktext">#${escapeHtml(channel?.name ?? id)}</span><span class="muted">${isVoiceChannel ? 'Voice channel' : 'Text channel'}</span><span class="value">${activity}</span></a>`;
}

function customMetricDisplay(metric) {
  if (metric.value === null) return '—';
  if (metric.operation === 'percentage') return `${formatNumber(metric.value, metric.decimals)}%`;
  return formatNumber(metric.value, metric.decimals);
}

function boardMetricWidget(title, value, detail, tooltip = '') {
  return `<article class="panel boardmetric" ${tooltip ? `data-tooltip="${escapeHtml(tooltip)}"` : ''}>
    <div><span class="muted">${escapeHtml(title)}</span><strong>${escapeHtml(value)}</strong></div>
    <span class="microcopy">${escapeHtml(detail)}</span>
  </article>`;
}

export function renderBoards(
  client,
  store,
  selectedGuildId,
  params = new URLSearchParams(),
) {
  const { guilds, guild } = selectedGuild(client, selectedGuildId);
  if (!guild) return '<h1>No Discord servers are connected yet.</h1>';
  const settings = store.getSettings(guild.id);
  const analytics = settings.analytics;
  const range = resolveTimeRange(params, settings.lookback || 30);
  const summary = store.summary(guild.id, range.days, range.now);
  const series = store.dailySeries(guild.id, range.days, range.now);
  const report = store.kpiReport(guild.id, range.days, range.now);
  const dashboards = analytics.dashboards;
  const selectedId = params.get('board') ?? dashboards[0]?.id;
  const board = dashboards.find((item) => item.id === selectedId) ?? dashboards[0];
  const customMetrics = calculateCustomMetrics(analytics.customMetrics, {
    summary,
    report,
    memberCount: guild.memberCount,
    days: range.days,
  });
  const customEvents = analytics.customEvents.map((definition) => {
    const eventSeries = store.customEventSeries(
      guild.id,
      definition,
      range.days,
      range.now,
    );
    return {
      ...definition,
      series: eventSeries,
      total: eventSeries.reduce((total, point) => total + point.value, 0),
    };
  });
  const forecastHistory = store.dailySeries(
    guild.id,
    Math.max(range.days, analytics.benchmarkDays),
    range.now,
  );
  const forecast = calculateLinearForecast(forecastHistory, {
    metric: 'messages',
    days: analytics.forecastDays,
  });
  const benchmarks = calculateInternalBenchmarks(
    forecastHistory,
    'messages',
    Math.min(7, Math.floor(forecastHistory.length / 2)),
  );
  const alertResults = evaluateAlertRules(analytics.alertRules, {
    summary,
    report,
    memberCount: guild.memberCount,
  });
  const d7 = report.retention.find((item) => item.day === 7);
  const active = report.engagement.activeMembers;
  const maxMessages = Math.max(1, ...series.map((day) => day.messages));
  const maxVoice = Math.max(1, ...series.map((day) => day.voiceSeconds));
  const forecastPoints = [
    ...forecast.history.slice(-14).map((point) => ({ ...point, future: false })),
    ...forecast.forecast.map((point) => ({ ...point, future: true })),
  ];
  const forecastMax = Math.max(1, ...forecastPoints.map((point) => point.value));

  const renderWidget = ({ id, size }) => {
    let content = '';
    if (id === 'active_members') {
      content = boardMetricWidget(
        'Active members',
        formatNumber(active),
        `${formatPercent(report.audience.wauMauStickiness)} WAU / MAU`,
        `${active} members sent a message or joined voice during ${range.label}.`,
      );
    } else if (id === 'messages') {
      content = boardMetricWidget(
        'Messages',
        formatNumber(summary.messages),
        `${formatNumber(summary.messages / Math.max(1, range.days), 1)} per day`,
        `${summary.messages} messages from ${report.engagement.activeMembers} active members.`,
      );
    } else if (id === 'voice') {
      content = boardMetricWidget(
        'Voice minutes',
        formatNumber(summary.voiceSeconds / 60, 0),
        formatDuration(summary.voiceSeconds),
        `${formatDuration(summary.voiceSeconds)} of tracked voice activity.`,
      );
    } else if (id === 'growth') {
      content = boardMetricWidget(
        'Net member growth',
        `${summary.joins - summary.leaves >= 0 ? '+' : ''}${summary.joins - summary.leaves}`,
        `${summary.joins} joined · ${summary.leaves} left`,
      );
    } else if (id === 'activation') {
      content = boardMetricWidget(
        'Activation',
        formatPercent(report.activation.rate),
        `${report.activation.activated}/${report.activation.eligible} eligible`,
        `${settings.kpis.activationWindowDays}-day first-contribution window.`,
      );
    } else if (id === 'retention') {
      content = boardMetricWidget(
        'D7 retention',
        formatPercent(d7?.rate),
        `${d7?.retained ?? 0}/${d7?.eligible ?? 0} eligible`,
        'Exact-day return seven days after joining.',
      );
    } else if (id === 'lifecycle') {
      content = `<article class="panel"><div class="panelhead"><div><h2>Lifecycle</h2><span class="muted">Controlled by your lifecycle settings</span></div><a class="button small" href="/?guild=${guild.id}&view=controls#lifecycle">Edit rules</a></div><div class="segmentgrid lifecycle-segments">${[
        ['Active', 'active', 'active', report.segments.active],
        ['At risk', 'atRisk', 'at-risk', report.segments.atRisk],
        ['Dormant', 'dormant', 'dormant', report.segments.dormant],
        ['Churned', 'churned', 'churned', report.segments.churned],
        ['Never activated', 'neverActivated', 'never-activated', report.segments.neverActivated],
      ].map(([label, key, status, value]) => `<a class="segment" href="/?guild=${guild.id}&view=explore&lifecycle=${key}"><span class="muted lifecycle-label"><i class="lifecycle-dot ${status}" aria-hidden="true"></i>${label}</span><strong>${value}</strong></a>`).join('')}</div></article>`;
    } else if (id === 'activity_chart') {
      content = `<article class="panel activitypanel"><div class="panelhead"><div><h2>Daily activity</h2><span class="muted">${escapeHtml(range.label)}</span></div><div class="legend"><span class="legenditem"><i class="swatch"></i>Messages</span><span class="legenditem"><i class="swatch voice"></i>Voice</span></div></div><div class="chart">${series.map((day) => `<a class="day" href="/?guild=${guild.id}&view=explore&from=${day.date}&to=${day.date}" data-tooltip="${escapeHtml(`${day.date}\n${day.messages} messages\n${Math.round(day.voiceSeconds / 60)} voice minutes\nClick to drill down`)}"><span class="bar" style="height:${Math.max(1, (day.messages / maxMessages) * 100)}%"></span><span class="bar voice" style="height:${Math.max(1, (day.voiceSeconds / maxVoice) * 100)}%"></span></a>`).join('')}</div><div class="chartlabels"><span>${series[0]?.date ?? ''}</span><span>${series.at(-1)?.date ?? ''}</span></div></article>`;
    } else if (id === 'forecast') {
      content = `<article class="panel"><div class="panelhead"><div><h2>Message projection</h2><span class="muted">${forecast.days}-day linear trend · no AI</span></div></div>${forecast.available ? `<div class="forecastchart">${forecastPoints.map((point) => `<span class="forecastbar ${point.future ? 'future' : ''}" data-tooltip="${escapeHtml(`${point.date}\n${point.future ? 'Projected' : 'Observed'}: ${formatNumber(point.value, 1)} messages`)}" style="height:${Math.max(2, (point.value / forecastMax) * 100)}%"></span>`).join('')}</div><div class="row between mt-10"><span class="muted">${forecast.slope >= 0 ? 'Upward' : 'Downward'} trend of ${formatNumber(Math.abs(forecast.slope), 1)} messages/day</span><span class="tag">Fit ${forecast.rSquared === null ? '—' : `${(forecast.rSquared * 100).toFixed(0)}%`}</span></div>` : '<p class="muted">At least three days of data are needed.</p>'}<p class="forecastnote">Directional projection only; it is not a prediction or guarantee.</p></article>`;
    } else if (id === 'benchmarks') {
      content = `<article class="panel"><div class="panelhead"><div><h2>Internal benchmark</h2><span class="muted">Your community against its own history</span></div></div><div class="rank"><span class="ranktext">Current daily average</span><span class="value">${formatNumber(benchmarks.currentAverage, 1)}</span></div><div class="rank"><span class="ranktext">Previous daily average</span><span class="value">${formatNumber(benchmarks.previousAverage, 1)}</span></div><div class="rank"><span class="ranktext">Change</span><span class="value">${formatPercent(benchmarks.changePercent, 1)}</span></div><div class="rank"><span class="ranktext">Latest-day percentile</span><span class="value">${formatPercent(benchmarks.historicalPercentile, 0)}</span></div></article>`;
    } else if (id === 'channels') {
      content = `<article class="panel"><div class="panelhead"><div><h2>Top channels</h2><span class="muted">Messages in selected period</span></div><a class="button small" href="/?guild=${guild.id}&view=explore">Explore</a></div>${topEntries(summary.channels, 7).map(([channelId, value], index) => `<a class="rank" href="/?guild=${guild.id}&view=explore&channel=${channelId}&${rangeQuery(range)}"><span class="num">${index + 1}</span><span class="ranktext">#${escapeHtml(guild.channels.cache.get(channelId)?.name ?? channelId)}</span><span class="value">${formatNumber(value)}</span></a>`).join('') || '<p class="muted">No channel activity yet.</p>'}</article>`;
    } else if (id === 'custom_metrics') {
      content = `<article class="panel"><div class="panelhead"><div><h2>Custom metrics</h2><span class="muted">Formula-free, safe calculations</span></div><a class="button small" href="/?guild=${guild.id}&view=controls#custom-metrics">Manage</a></div>${customMetrics.map((metric) => `<div class="rank"><span class="ranktext">${escapeHtml(metric.name)}</span><span class="value">${customMetricDisplay(metric)}</span></div>`).join('') || '<p class="muted">Create a custom metric in Settings.</p>'}</article>`;
    } else if (id === 'custom_events') {
      content = `<article class="panel"><div class="panelhead"><div><h2>Custom events</h2><span class="muted">Derived from Discord activity already collected</span></div><a class="button small" href="/?guild=${guild.id}&view=controls#custom-events">Manage</a></div>${customEvents.map((event) => `<div class="rank"><span class="ranktext">${escapeHtml(event.name)}</span><span class="muted">${escapeHtml(CUSTOM_EVENT_TYPES[event.type])}</span><span class="value">${formatNumber(event.total, event.type === 'voice_minutes' ? 1 : 0)}</span></div>`).join('') || '<p class="muted">Create a custom event in Settings.</p>'}</article>`;
    } else if (id === 'alerts') {
      content = `<article class="panel"><div class="panelhead"><div><h2>Alert status</h2><span class="muted">Evaluated from current data</span></div><a class="button small" href="/?guild=${guild.id}&view=controls#alerts">Manage</a></div>${alertResults.map((result) => `<div class="${result.triggered ? 'alert' : 'healthy'}">${escapeHtml(result.message)}</div>`).join('') || '<p class="muted">No custom alert rules configured.</p>'}</article>`;
    }
    return `<div class="boardwidget size-${size}" data-widget="${id}">${content}</div>`;
  };

  const tabs = `<nav class="boardtabs" aria-label="Saved dashboards">${dashboards.map((item) => `<a class="${item.id === board.id ? 'active' : ''}" href="/?guild=${guild.id}&view=boards&board=${encodeURIComponent(item.id)}&${rangeQuery(range)}">${escapeHtml(item.name)}</a>`).join('')}<a href="/?guild=${guild.id}&view=controls#dashboards">+ Manage dashboards</a></nav>`;
  const actions = rangeControls(
    guild,
    'boards',
    range,
    `<input type="hidden" name="board" value="${escapeHtml(board.id)}"><button class="button small" type="button" onclick="window.print()">Print / PDF</button><a class="button small" href="/api/guild/${guild.id}/board/${encodeURIComponent(board.id)}.json?${rangeQuery(range)}">JSON</a><a class="button small" href="/api/guild/${guild.id}/board/${encodeURIComponent(board.id)}.csv?${rangeQuery(range)}">CSV</a>`,
  );
  const body = `${tabs}<div class="sectiontitle"><div><h2>${escapeHtml(board.name)}</h2><p>${escapeHtml(board.description || 'Saved server dashboard')}</p></div></div><section class="boardgrid">${board.widgets.map(renderWidget).join('')}</section>`;
  return shell({
    guilds,
    guild,
    view: 'boards',
    title: board.name,
    subtitle: 'Custom, shareable analytics dashboard',
    body,
    actions,
    days: range.days,
  });
}

export function renderExplore(
  client,
  store,
  selectedGuildId,
  params = new URLSearchParams(),
) {
  const { guilds, guild } = selectedGuild(client, selectedGuildId);
  if (!guild) return '<h1>No Discord servers are connected yet.</h1>';
  const settings = store.getSettings(guild.id);
  const range = resolveTimeRange(params, settings.lookback || 30);
  const channelId = /^\d{17,20}$/.test(params.get('channel') ?? '')
    ? params.get('channel')
    : '';
  const roleId = /^\d{17,20}$/.test(params.get('role') ?? '') ? params.get('role') : '';
  const allowedLifecycles = new Set(['active', 'atRisk', 'dormant', 'churned', 'neverActivated']);
  const lifecycle = allowedLifecycles.has(params.get('lifecycle'))
    ? params.get('lifecycle')
    : '';
  const baseSeries = store.dailySeries(guild.id, range.days, range.now);
  const profiles = store.listMemberProfiles?.(
    guild.id,
    DASHBOARD_MEMBER_LIMIT,
    { includeRoleHistory: false },
  ) ?? [];
  const lifecycleIds = lifecycle
    ? new Set((store.listKpiMembers?.(guild.id, lifecycle, range.now) ?? []).map((item) => item.userId))
    : null;
  const roleIds = roleId
    ? new Set(profiles.filter((profile) => profile.currentRoles.includes(roleId)).map((profile) => profile.userId))
    : null;
  const selectedUsers = lifecycleIds || roleIds
    ? new Set(profiles
      .filter((profile) => (!lifecycleIds || lifecycleIds.has(profile.userId))
        && (!roleIds || roleIds.has(profile.userId)))
      .map((profile) => profile.userId))
    : null;
  const series = baseSeries.map((day) => {
    if (channelId) {
      return {
        ...day,
        messages: day.channels[channelId] ?? 0,
        voiceSeconds: day.voiceChannels[channelId] ?? 0,
        activeMembers: null,
      };
    }
    if (selectedUsers) {
      const activeIds = new Set([
        ...Object.keys(day.users).filter((id) => selectedUsers.has(id)),
        ...Object.keys(day.voiceUsers).filter((id) => selectedUsers.has(id)),
      ]);
      return {
        ...day,
        messages: [...selectedUsers].reduce((total, id) => total + (day.users[id] ?? 0), 0),
        voiceSeconds: [...selectedUsers].reduce(
          (total, id) => total + (day.voiceUsers[id] ?? 0),
          0,
        ),
        activeMembers: activeIds.size,
      };
    }
    return {
      ...day,
      activeMembers: new Set([
        ...Object.keys(day.users),
        ...Object.keys(day.voiceUsers),
      ]).size,
    };
  });
  const maxMessages = Math.max(1, ...series.map((day) => day.messages));
  const maxVoice = Math.max(1, ...series.map((day) => day.voiceSeconds));
  const channels = new Map();
  for (const day of baseSeries) {
    for (const [id, messages] of Object.entries(day.channels)) {
      const current = channels.get(id) ?? { messages: 0, voiceSeconds: 0 };
      current.messages += messages;
      current.voiceSeconds += day.voiceChannels[id] ?? 0;
      channels.set(id, current);
    }
    for (const [id, voiceSeconds] of Object.entries(day.voiceChannels)) {
      const current = channels.get(id) ?? { messages: 0, voiceSeconds: 0 };
      if (!day.channels[id]) current.voiceSeconds += voiceSeconds;
      channels.set(id, current);
    }
  }
  const memberParams = new URLSearchParams();
  if (roleId) memberParams.set('role', roleId);
  const memberRows = getMemberRows(guild, store, memberParams, profiles)
    .filter((row) => !lifecycleIds || lifecycleIds.has(row.userId))
    .slice(0, 50);
  const filterBody = `<form class="panel filterbar" method="get">
    <input type="hidden" name="guild" value="${guild.id}"><input type="hidden" name="view" value="explore">
    <div class="field"><label>From</label><input class="input" type="date" name="from" value="${range.start}"></div>
    <div class="field"><label>To</label><input class="input" type="date" name="to" value="${range.end}"></div>
    <div class="field"><label>Channel</label><select class="select" name="channel"><option value="">All channels</option>${[...guild.channels.cache.values()].map((channel) => `<option value="${channel.id}" ${channel.id === channelId ? 'selected' : ''}>#${escapeHtml(channel.name)}</option>`).join('')}</select></div>
    <div class="field"><label>Current role</label><select class="select" name="role"><option value="">All roles</option>${[...guild.roles.cache.values()].filter((role) => role.id !== guild.id).map((role) => `<option value="${role.id}" ${role.id === roleId ? 'selected' : ''}>${escapeHtml(role.name)}</option>`).join('')}</select></div>
    <div class="field"><label>Lifecycle</label><select class="select" name="lifecycle"><option value="">All lifecycle stages</option>${[['active', 'Active'], ['atRisk', 'At risk'], ['dormant', 'Dormant'], ['churned', 'Churned'], ['neverActivated', 'Never activated']].map(([value, label]) => `<option value="${value}" ${value === lifecycle ? 'selected' : ''}>${label}</option>`).join('')}</select></div>
    <div class="filteractions"><button class="button primary">Apply filters</button><a class="button" href="/?guild=${guild.id}&view=explore">Reset</a></div>
  </form>`;
  const body = `${filterBody}${channelId && selectedUsers ? '<div class="alert">Channel totals cannot be intersected with member-role or lifecycle filters because Discord activity is stored as privacy-preserving daily aggregates. The chart currently applies the channel filter.</div>' : ''}
  <section class="drillgrid">
    <article class="panel activitypanel"><div class="panelhead"><div><h2>Filtered activity</h2><span class="muted">${escapeHtml(range.label)}</span></div><div class="legend"><span class="legenditem"><i class="swatch"></i>Messages</span><span class="legenditem"><i class="swatch voice"></i>Voice</span></div></div><div class="chart">${series.map((day) => `<div class="day" data-tooltip="${escapeHtml(`${day.date}\n${day.messages} messages\n${formatNumber(day.voiceSeconds / 60, 1)} voice minutes${day.activeMembers === null ? '' : `\n${day.activeMembers} active members`}`)}"><span class="bar" style="height:${Math.max(1, (day.messages / maxMessages) * 100)}%"></span><span class="bar voice" style="height:${Math.max(1, (day.voiceSeconds / maxVoice) * 100)}%"></span></div>`).join('')}</div><div class="chartlabels"><span>${series[0]?.date ?? ''}</span><span>${series.at(-1)?.date ?? ''}</span></div></article>
    <article class="panel"><div class="panelhead"><div><h2>Selection totals</h2><span class="muted">Joins and leaves remain server-wide</span></div></div><div class="rank"><span class="ranktext">Messages</span><span class="value">${formatNumber(series.reduce((total, day) => total + day.messages, 0))}</span></div><div class="rank"><span class="ranktext">Voice minutes</span><span class="value">${formatNumber(series.reduce((total, day) => total + day.voiceSeconds, 0) / 60, 1)}</span></div><div class="rank"><span class="ranktext">Members in segment</span><span class="value">${selectedUsers ? selectedUsers.size : formatNumber(guild.memberCount)}</span></div><div class="rank"><span class="ranktext">Date span</span><span class="value">${range.days}d</span></div></article>
  </section>
  <section class="panel tablepanel"><div class="panelhead"><div><h2>Daily drill-down</h2><span class="muted">Hover charts; inspect exact values here</span></div></div><div class="tablewrap"><table><thead><tr><th>Date</th><th>Messages</th><th>Voice minutes</th><th>Active members</th><th>Server joins</th><th>Server leaves</th></tr></thead><tbody>${[...series].reverse().map((day) => `<tr><td>${day.date}</td><td>${formatNumber(day.messages)}</td><td>${formatNumber(day.voiceSeconds / 60, 1)}</td><td>${day.activeMembers === null ? '—' : formatNumber(day.activeMembers)}</td><td>${day.joins}</td><td>${day.leaves}</td></tr>`).join('')}</tbody></table></div></section>
  <section class="kpitables" id="channels"><article class="panel"><div class="panelhead"><div><h2>Channel breakdown</h2><span class="muted">${channels.size} channels with activity</span></div></div>${[...channels.entries()].sort(([, left], [, right]) => right.messages - left.messages).slice(0, 25).map(([id, value]) => renderChannelBreakdownRow(guild, id, value, range)).join('') || '<p class="muted">No channel data in this period.</p>'}</article>
  <article class="panel"><div class="panelhead"><div><h2>Member segment</h2><span class="muted">Current roles and lifecycle classification</span></div><a class="button small" href="/?guild=${guild.id}&view=members${roleId ? `&role=${roleId}` : ''}">Full explorer</a></div>${memberRows.slice(0, 15).map((member) => `<div class="rank"><span class="ranktext">${escapeHtml(member.name)}</span><span class="muted">${formatNumber(member.messageCount)} lifetime messages</span><span class="value">${member.channelsPostedIn.length} ch</span></div>`).join('') || '<p class="muted">No members match the selected segment.</p>'}</article></section>`;
  return shell({
    guilds,
    guild,
    view: 'explore',
    title: 'Explore',
    subtitle: 'Filter, segment, hover, and drill into the underlying aggregates',
    body,
    days: range.days,
  });
}

export function renderContent(
  client,
  store,
  selectedGuildId,
  days = 7,
  params = new URLSearchParams(),
) {
  const { guilds, guild } = selectedGuild(client, selectedGuildId);
  if (!guild) return '<h1>No Discord servers are connected yet.</h1>';
  const range = resolveTimeRange(params, days);
  days = range.days;
  const report = store.contentReport(guild.id, days, range.now);
  const definitions = store.listTopicDefinitions(guild.id, { includeDisabled: true });
  const dailySummaries = store.listDailyContentSummaries(guild.id, 7);
  const weeklySummaries = store.listWeeklyContentSummaries(guild.id, 8);
  const latest = dailySummaries[0];
  const negativeShare = report.overall.messages
    ? (report.overall.negativeMessages / report.overall.messages) * 100
    : 0;
  const actions = rangeControls(
    guild,
    'content',
    range,
    `<a class="button small" href="/api/guild/${guild.id}/content.json?${rangeQuery(range)}">Export JSON</a>`,
  );
  const body = `
  <nav class="viewtabs" aria-label="Content intelligence sections"><a class="active" href="#summary">Summary</a><a href="#health">Conversation health</a><a href="#trends">Trends</a><a href="#emerging">Emerging topics</a><a href="#topics">Topics</a><a href="#daily">Daily reports</a><a href="#weekly">Friday reports</a><a href="#definitions">Definitions</a></nav>
  <section class="cards" id="summary">
    <article class="card"><span>Analyzed messages</span><strong>${report.overall.messages.toLocaleString()}</strong><small>Aggregate-only heuristic pass</small></article>
    <article class="card"><span>Negative sentiment</span><strong>${formatPercent(negativeShare)}</strong><small>${report.overall.negativeMessages.toLocaleString()} messages</small></article>
    <article class="card"><span>Issues reported</span><strong>${report.overall.issueMessages.toLocaleString()}</strong><small>Problem-language matches</small></article>
    <article class="card"><span>Resolutions</span><strong>${report.overall.resolvedMessages.toLocaleString()}</strong><small>Fixed or resolved language</small></article>
    <article class="card"><span>Sentiment score</span><strong>${report.overall.averageSentiment.toFixed(2)}</strong><small>Lexicon average per message</small></article>
  </section>
  <div class="sectiontitle" id="health"><div><h2>Conversation health</h2><p>Privacy-safe reply, reaction, contributor, repetition, and risk signals.</p></div></div>
  <section class="cards">
    <article class="card"><span>Unique contributors</span><strong>${report.health.uniqueContributors.toLocaleString()}</strong><small>Across analyzed messages</small></article>
    <article class="card"><span>Unanswered questions</span><strong>${report.health.unansweredQuestions.toLocaleString()}</strong><small>${formatPercent(report.health.unansweredQuestionRate * 100)} of detected questions</small></article>
    <article class="card"><span>Median first response</span><strong>${report.health.medianFirstResponseSeconds === null ? '—' : formatDuration(report.health.medianFirstResponseSeconds)}</strong><small>Explicit Discord replies</small></article>
    <article class="card"><span>Reaction reach</span><strong>${formatPercent(report.health.reactionRate * 100)}</strong><small>${report.health.reactions.toLocaleString()} reactions added</small></article>
    <article class="card"><span>Spam or scam flags</span><strong>${(report.health.spamMessages + report.health.scamMessages).toLocaleString()}</strong><small>Local rule matches for review</small></article>
    <article class="card"><span>Repeated messages</span><strong>${report.health.repeatedMessages.toLocaleString()}</strong><small>${report.health.repeatedDomains.toLocaleString()} repeated link domains</small></article>
  </section>
  <div class="sectiontitle" id="trends"><div><h2>Detected trends</h2><p>Compared with 7-day and 30-day baselines; guarded by volume, contributor, spread, and confidence thresholds.</p></div></div>
  <section class="panel">${report.trends.slice(0, 12).map((trend) => `<div class="item row between"><span><strong>${escapeHtml(trend.signalLabel)}</strong><span class="muted">${escapeHtml(trend.trendDate)} · ${escapeHtml(trend.direction)} · ${formatPercent(trend.currentValue * 100)} now versus ${formatPercent(trend.baseline7 * 100)} baseline · ${trend.contributorCount} contributors across ${trend.channelCount} channels</span></span><span class="tag ${trend.impact === 'improvement' ? 'good' : trend.impact === 'risk' ? 'warn' : ''}">${escapeHtml(trend.severity)} · ${formatPercent(trend.confidence * 100)} confidence</span></div>`).join('') || '<p class="muted">No trend passed the current evidence and confidence thresholds in this period.</p>'}</section>
  <div class="sectiontitle" id="emerging"><div><h2>Emerging topics</h2><p>Local TF-IDF/NMF discovery over encrypted, short-lived, unmatched excerpts. No excerpts or identifiers are retained.</p></div></div>
  <section class="panel emerging-list">${report.emergingTopics.slice(0, 12).map((topic) => `<article class="emerging-topic-card"><div class="emerging-topic-head"><div><h3 class="emerging-topic-title">${escapeHtml(topic.label)}</h3><div class="emerging-topic-meta"><span>${escapeHtml(topic.discoveryDate)}</span><span>${topic.messageCount} messages</span><span>${topic.contributorCount} contributors</span><span>${topic.channelCount} channels</span><span>${topic.daysSeen} ${topic.daysSeen === 1 ? 'day' : 'days'} seen</span></div></div><span class="tag emerging-topic-confidence ${topic.daysSeen > 1 ? 'good' : ''}">${formatPercent(topic.confidence * 100)} confidence</span></div><div class="emerging-topic-keywords"><strong>Keywords</strong>${topic.keywords.map((keyword) => `<span class="emerging-topic-keyword">${escapeHtml(keyword)}</span>`).join('')}</div></article>`).join('') || '<p class="muted">No unknown topic passed the document and contributor-support thresholds in this period.</p>'}</section>
  <section class="dashboardgrid">
    <article class="panel tablepanel" id="topics"><div class="panelhead"><div><h2>Topic performance</h2><span class="muted">A message counts once per matched topic</span></div></div><div class="tablewrap"><table><thead><tr><th>Topic</th><th>Mentions</th><th>Contributors</th><th>Negative</th><th>Issues</th><th>Resolved</th><th>Sentiment</th></tr></thead><tbody>${report.topics.map((topic) => `<tr><td class="membername">${escapeHtml(topic.label)}</td><td class="value">${topic.messages}</td><td>${topic.uniqueContributors}</td><td>${topic.negativeMessages} · ${formatPercent((topic.negativeMessages / Math.max(1, topic.messages)) * 100)}</td><td>${topic.issueMessages}</td><td>${topic.resolvedMessages}</td><td>${topic.averageSentiment.toFixed(2)}</td></tr>`).join('') || '<tr><td colspan="7" class="empty">Topic metrics appear after content analysis is enabled and new messages arrive.</td></tr>'}</tbody></table></div></article>
    <article class="panel"><div class="panelhead"><div><h2>Latest daily brief</h2><span class="muted">${latest ? `${escapeHtml(latest.summaryDate)} · ${escapeHtml(latest.source)}` : 'No report generated yet'}</span></div></div>${latest ? `<h3>${escapeHtml(latest.summary.headline)}</h3><p>${escapeHtml(latest.summary.summary)}</p>${latest.summary.risks?.length ? `<div class="alert">${latest.summary.risks.map(escapeHtml).join('<br>')}</div>` : '<div class="healthy">No elevated topic risk was identified.</div>'}${latest.summary.actions?.length ? `<div class="sectiontitle"><h2>Suggested actions</h2></div>${latest.summary.actions.map((action) => `<div class="item">${escapeHtml(action)}</div>`).join('')}` : ''}` : '<p class="muted">The first completed-day report runs after the configured UTC report hour.</p>'}</article>
  </section>
  <div class="sectiontitle" id="daily"><div><h2>Daily intelligence</h2><p>AI reports use encrypted, redacted, temporary excerpts; heuristic reports use aggregates only.</p></div></div>
  <section class="panel">${dailySummaries.map((entry) => `<div class="item row between daily-report-row"><div class="daily-report-copy"><strong>${escapeHtml(entry.summaryDate)} · ${escapeHtml(entry.summary.headline)}</strong><span class="muted">${escapeHtml(entry.summary.summary)}</span></div><span class="tag ${entry.source === 'ai' ? 'good' : ''}">${escapeHtml(entry.source)}${entry.model ? ` · ${escapeHtml(entry.model)}` : ''}</span></div>`).join('') || '<p class="muted">No daily summaries yet.</p>'}</section>
  <div class="sectiontitle" id="weekly"><div><h2>Friday reports</h2><p>Built from seven daily summaries and aggregate trend data.</p></div></div>
  <section class="panel">${weeklySummaries.map((entry) => `<div class="item"><div class="row between"><strong>${escapeHtml(entry.periodStart)}–${escapeHtml(entry.periodEnd)} · ${escapeHtml(entry.summary.headline)}</strong><span class="tag">${escapeHtml(entry.source)}</span></div><p class="muted">${escapeHtml(entry.summary.summary)}</p></div>`).join('') || '<p class="muted">The first Friday report appears after the configured report hour.</p>'}</section>
  <div class="sectiontitle" id="definitions"><div><h2>Topic definitions</h2><p>Use comma-separated words or phrases. Changes affect new messages only.</p></div></div>
  <section class="panel">${definitions.map((topic) => `<form class="item row" method="post" action="/action"><input type="hidden" name="guild" value="${guild.id}"><input type="hidden" name="action" value="topic_upsert"><input type="hidden" name="returnView" value="content"><input type="hidden" name="key" value="${escapeHtml(topic.key)}"><div class="field"><label>Label</label><input class="input" name="label" value="${escapeHtml(topic.label)}" maxlength="60" required></div><div class="field" style="flex:1"><label>Terms</label><input class="input" name="terms" value="${escapeHtml(topic.terms.join(', '))}" required></div><button class="button small">Save</button></form><form class="row" method="post" action="/action"><input type="hidden" name="guild" value="${guild.id}"><input type="hidden" name="action" value="topic_toggle"><input type="hidden" name="returnView" value="content"><input type="hidden" name="key" value="${escapeHtml(topic.key)}"><input type="hidden" name="enabled" value="${topic.enabled ? '0' : '1'}"><button class="button small ${topic.enabled ? 'danger' : 'primary'}">${topic.enabled ? 'Disable' : 'Enable'} ${escapeHtml(topic.label)}</button></form>`).join('')}<form class="item row" method="post" action="/action"><input type="hidden" name="guild" value="${guild.id}"><input type="hidden" name="action" value="topic_upsert"><input type="hidden" name="returnView" value="content"><div class="field"><label>New key</label><input class="input" name="key" placeholder="order_execution" pattern="[a-z0-9_]{2,40}" required></div><div class="field"><label>Label</label><input class="input" name="label" placeholder="Order execution" maxlength="60" required></div><div class="field" style="flex:1"><label>Terms</label><input class="input" name="terms" placeholder="order failed, execution issue, rejected order" required></div><button class="button primary">Add topic</button></form></section>`;
  return shell({
    guilds,
    guild,
    view: 'content',
    title: 'Topics & Sentiment',
    subtitle: 'Heuristic message intelligence with optional daily AI enrichment',
    body,
    actions,
    days,
  });
}

export function renderEngagement(
  client,
  store,
  selectedGuildId,
  days = 30,
  params = new URLSearchParams(),
) {
  const { guilds, guild } = selectedGuild(client, selectedGuildId);
  if (!guild) return '<h1>No Discord servers are connected yet.</h1>';
  const range = resolveTimeRange(params, days);
  const report = store.engagementReport(guild.id, range.days, range.now);
  const maximum = Math.max(
    1,
    ...report.daily.map((day) => Math.max(day.reactionAdds, day.interestAdds)),
  );
  const statusLabel = (status) => ({
    1: 'Scheduled',
    2: 'Active',
    3: 'Completed',
    4: 'Cancelled',
    SCHEDULED: 'Scheduled',
    ACTIVE: 'Active',
    COMPLETED: 'Completed',
    CANCELED: 'Cancelled',
  })[status] ?? String(status ?? 'Unknown');
  const actions = rangeControls(
    guild,
    'engagement',
    range,
    `<a class="button small" href="/api/guild/${guild.id}/engagement.json?${rangeQuery(range)}">Export JSON</a>`,
  );
  const body = `
  <nav class="viewtabs" aria-label="Engagement sections"><a class="active" href="#summary">Summary</a><a href="#daily">Daily trend</a><a href="#announcements">Announcements</a><a href="#events">Events</a></nav>
  <section class="cards" id="summary">
    <article class="card"><span>Reactions added</span><strong>${formatNumber(report.totals.reactionAdds)}</strong><small>${formatNumber(report.totals.reactionRemoves)} removed in this period</small></article>
    <article class="card"><span>Unique reactors</span><strong>${formatNumber(report.totals.uniqueReactors)}</strong><small>Privacy-safe distinct members</small></article>
    <article class="card"><span>Reaction reach</span><strong>${formatPercent(report.totals.reactionReach * 100, 1)}</strong><small>${report.totals.reactedPosts}/${report.totals.posts} tracked posts received a reaction</small></article>
    <article class="card"><span>New event interest</span><strong>${formatNumber(report.totals.interestAdds)}</strong><small>${formatNumber(report.totals.interestRemoves)} unsubscribed in this period</small></article>
    <article class="card"><span>Current event interest</span><strong>${formatNumber(report.totals.currentEventInterest)}</strong><small>Across known scheduled events</small></article>
  </section>
  <div class="sectiontitle" id="daily"><div><h2>Daily engagement</h2><p>New reactions and scheduled-event subscriptions by UTC day.</p></div></div>
  <section class="panel"><div class="panelhead"><div><h2>Engagement activity</h2><span class="muted">${escapeHtml(range.label)}</span></div><div class="legend"><span class="legenditem"><i class="swatch"></i>Reactions</span><span class="legenditem"><i class="swatch voice"></i>Event interest</span></div></div><div class="chart">${report.daily.map((day) => `<div class="day" data-tooltip="${escapeHtml(`${day.date}\n${day.reactionAdds} reactions added · ${day.reactionRemoves} removed\n${day.interestAdds} event subscriptions · ${day.interestRemoves} removed`)}"><span class="bar" style="height:${Math.max(1, (day.reactionAdds / maximum) * 100).toFixed(1)}%"></span><span class="bar voice" style="height:${Math.max(1, (day.interestAdds / maximum) * 100).toFixed(1)}%"></span></div>`).join('')}</div><div class="chartlabels"><span>${report.period.start}</span><span>${report.period.end}</span></div></section>
  <div class="sectiontitle" id="announcements"><div><h2>Announcement performance</h2><p>Current reactions for posts published in the selected period.</p></div><a class="button small" href="/?guild=${guild.id}&view=controls#engagement">Configure channels</a></div>
  <section class="panel tablepanel"><div class="tablewrap"><table><thead><tr><th>Post</th><th>Published</th><th>Reactions</th><th>Unique reactors</th><th>Emoji mix</th><th>Status</th></tr></thead><tbody>${report.posts.map((post) => `<tr><td><a class="membername" href="https://discord.com/channels/${guild.id}/${post.channelId}/${post.messageId}" target="_blank" rel="noreferrer">#${escapeHtml(guild.channels.cache.get(post.channelId)?.name ?? post.channelId)} · open post</a></td><td>${escapeHtml(formatDate(post.publishedAt))}</td><td class="value">${formatNumber(post.reactions)}</td><td class="value">${formatNumber(post.uniqueReactors)}</td><td>${post.emojis.slice(0, 6).map((emoji) => `<span class="rolepill">${escapeHtml(emoji.name)} · ${formatNumber(emoji.count)}</span>`).join('') || '<span class="muted">None</span>'}</td><td><span class="tag ${post.deletedAt ? 'warn' : 'good'}">${post.deletedAt ? 'Deleted' : 'Live'}</span></td></tr>`).join('') || '<tr><td colspan="6" class="empty">No tracked announcement posts were published in this period.</td></tr>'}</tbody></table></div></section>
  <div class="sectiontitle" id="events"><div><h2>Scheduled-event interest</h2><p>Current subscribers plus interest gained and lost during the selected period.</p></div></div>
  <section class="panel tablepanel"><div class="tablewrap"><table><thead><tr><th>Event</th><th>Starts</th><th>Status</th><th>Current interest</th><th>Gained</th><th>Lost</th><th>Net</th></tr></thead><tbody>${report.events.map((event) => `<tr><td><a class="membername" href="https://discord.com/events/${guild.id}/${event.eventId}" target="_blank" rel="noreferrer">${escapeHtml(event.name)}</a></td><td>${escapeHtml(formatDate(event.scheduledStartAt, 'Not scheduled'))}</td><td><span class="tag">${escapeHtml(statusLabel(event.status))}</span></td><td class="value">${formatNumber(event.currentInterest)}</td><td class="value">${formatNumber(event.interestAdds)}</td><td class="value">${formatNumber(event.interestRemoves)}</td><td class="value">${event.interestAdds - event.interestRemoves >= 0 ? '+' : ''}${formatNumber(event.interestAdds - event.interestRemoves)}</td></tr>`).join('') || '<tr><td colspan="7" class="empty">No Discord scheduled events have been observed yet.</td></tr>'}</tbody></table></div></section>
  <p class="forecastnote">Daily history starts when this version is deployed. Current scheduled-event subscriber counts are synchronized from Discord at startup; historical subscription dates cannot be backfilled.</p>`;
  return shell({
    guilds,
    guild,
    view: 'engagement',
    title: 'Engagement',
    subtitle: 'Announcement reactions and scheduled-event interest',
    body,
    actions,
    days: range.days,
  });
}

export function renderAgent(
  client,
  selectedGuildId,
  days = 30,
  dify = {},
) {
  const { guilds, guild } = selectedGuild(client, selectedGuildId);
  if (!guild) return '<h1>No Discord servers are connected yet.</h1>';
  const selectedDays = Math.max(1, Math.min(90, Number(days) || 30));
  if (!dify.configured) {
    const status = dify.enabled
      ? 'Dify is enabled but its app key or configuration is incomplete.'
      : 'Dify is disabled until its server-side settings are configured.';
    const body = `<section class="panel"><div class="panelhead"><div><h2>Agent connection is not active</h2><span class="muted">${escapeHtml(status)}</span></div><span class="tag warn">Setup required</span></div>
      <div class="agentfacts">
        <div class="agentfact"><strong>1. Publish a conversational Dify app</strong><span>Use Chatflow, Agent, New Agent, or Chatbot. Pulseboard uses Dify's streaming chat endpoint.</span></div>
        <div class="agentfact"><strong>2. Add a text input named pulseboard_context</strong><span>The server fills it with aggregate KPI, activity, topic, and sentiment data.</span></div>
        <div class="agentfact"><strong>3. Configure the bot host</strong><span>Set DIFY_ENABLED, DIFY_API_BASE_URL, DIFY_API_KEY, and DIFY_CONTEXT_INPUT_NAME in the private .env file.</span></div>
        <div class="agentfact"><strong>4. Restart and run the readiness check</strong><span>The Dify key remains on the Pulseboard server and is never sent to browser code.</span></div>
      </div></section>`;
    return shell({
      guilds,
      guild,
      view: 'agent',
      title: 'AI Agent',
      subtitle: 'Private, server-mediated Dify connection',
      body,
      days: selectedDays,
    });
  }

  const body = `<section class="agentlayout">
    <article class="panel agentchat">
      <div class="panelhead"><div><h2>Ask about ${escapeHtml(guild.name)}</h2><span class="muted">Answers use the latest ${selectedDays} days of aggregate Pulseboard data.</span></div><div class="row"><span class="tag good">Dify configured</span><button id="agent-new" class="button small" type="button">New conversation</button></div></div>
      <div id="agent-messages" class="agentmessages" aria-live="polite"><div class="agentempty"><div><strong>Community intelligence assistant</strong><span>Try “What changed this week?” or “Which topics need attention?”</span></div></div></div>
      <form id="agent-form" class="agentcomposer">
        <textarea id="agent-query" maxlength="4000" required aria-label="Message for the agent" placeholder="Ask a question about this dashboard…"></textarea>
        <div class="agentactions"><button id="agent-send" class="button primary" type="submit">Send</button><button id="agent-stop" class="button" type="button" disabled>Stop</button></div>
      </form>
      <span id="agent-status" class="muted mt-10">The agent receives aggregate analytics only.</span>
    </article>
    <aside class="panel">
      <div class="panelhead"><div><h2>Data boundary</h2><span class="muted">Prepared by Pulseboard before each request</span></div></div>
      <div class="agentfacts">
        <div class="agentfact"><strong>Included</strong><span>Daily totals, KPI aggregates, lifecycle counts, topic volumes, and sentiment aggregates.</span></div>
        <div class="agentfact"><strong>Excluded</strong><span>Message bodies, usernames, member IDs, channel IDs, dashboard credentials, and Discord credentials.</span></div>
        <div class="agentfact"><strong>Authentication</strong><span>The Dify app key stays in the server environment. Browser requests use the existing dashboard session.</span></div>
        <div class="agentfact"><strong>Conversation scope</strong><span>Dify conversation IDs are stored only in this browser tab and server-bound to this dashboard login and Discord server.</span></div>
      </div>
    </aside>
  </section>
  <script>
  (() => {
    const guildId = ${JSON.stringify(guild.id)};
    const days = ${JSON.stringify(selectedDays)};
    const messages = document.querySelector('#agent-messages');
    const form = document.querySelector('#agent-form');
    const query = document.querySelector('#agent-query');
    const send = document.querySelector('#agent-send');
    const stop = document.querySelector('#agent-stop');
    const status = document.querySelector('#agent-status');
    const storageKey = 'pulseboard:dify:conversation:' + guildId;
    let conversationId = sessionStorage.getItem(storageKey) || '';
    let taskId = '';
    let controller = null;

    function clearEmpty() {
      messages.querySelector('.agentempty')?.remove();
    }

    function addMessage(role, text = '') {
      clearEmpty();
      const item = document.createElement('div');
      item.className = 'agentmessage ' + role;
      item.textContent = text;
      messages.append(item);
      messages.scrollTop = messages.scrollHeight;
      return item;
    }

    function rememberConversation(value) {
      if (!value) return;
      conversationId = value;
      sessionStorage.setItem(storageKey, value);
    }

    async function responseError(response) {
      try {
        const value = await response.json();
        return value.error || value.message || 'Agent request failed.';
      } catch {
        return 'Agent request failed with HTTP ' + response.status + '.';
      }
    }

    async function stopGeneration() {
      if (!controller) return;
      const currentTask = taskId;
      if (currentTask) {
        fetch('/api/guild/' + guildId + '/agent/stop', {
          method: 'POST',
          headers: {'content-type': 'application/json', 'x-pulseboard-request': '1'},
          body: JSON.stringify({taskId: currentTask}),
        }).catch(() => {});
      }
      controller.abort();
      status.textContent = 'Generation stopped.';
    }

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const value = query.value.trim();
      if (!value || controller) return;
      addMessage('user', value);
      const answerNode = addMessage('assistant', '');
      query.value = '';
      send.disabled = true;
      stop.disabled = false;
      status.textContent = 'Dify is working…';
      taskId = '';
      controller = new AbortController();
      let answer = '';
      let buffer = '';
      let sawAgentDelta = false;
      try {
        const response = await fetch('/api/guild/' + guildId + '/agent?days=' + days, {
          method: 'POST',
          headers: {'content-type': 'application/json', 'x-pulseboard-request': '1'},
          body: JSON.stringify({query: value, conversationId}),
          signal: controller.signal,
        });
        if (!response.ok) throw new Error(await responseError(response));
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        while (true) {
          const result = await reader.read();
          if (result.done) break;
          buffer += decoder.decode(result.value, {stream: true});
          const lines = buffer.split('\\n');
          buffer = lines.pop() || '';
          for (const rawLine of lines) {
            const line = rawLine.trimEnd();
            if (!line.startsWith('data: ')) continue;
            const payload = JSON.parse(line.slice(6));
            if (payload.task_id) taskId = payload.task_id;
            if (payload.conversation_id) rememberConversation(payload.conversation_id);
            if (payload.event === 'agent_message') {
              sawAgentDelta = true;
              answer += payload.answer || '';
            } else if (payload.event === 'message') {
              if (sawAgentDelta) answer = payload.answer || answer;
              else answer += payload.answer || '';
            } else if (payload.event === 'error') {
              throw new Error(payload.message || 'Dify ended the stream with an error.');
            } else if (
              payload.event === 'workflow_finished'
              && payload.data?.status === 'failed'
            ) {
              throw new Error(payload.data.error || 'The Dify workflow failed.');
            }
            answerNode.textContent = answer;
            messages.scrollTop = messages.scrollHeight;
          }
        }
        if (!answer) answerNode.textContent = 'Dify returned no answer text.';
        status.textContent = 'Complete.';
      } catch (error) {
        if (error.name === 'AbortError') {
          if (!answer) answerNode.textContent = 'Generation stopped.';
        } else {
          answerNode.classList.add('error');
          answerNode.textContent = error.message;
          status.textContent = 'Agent request failed.';
        }
      } finally {
        controller = null;
        taskId = '';
        send.disabled = false;
        stop.disabled = true;
        query.focus();
      }
    });

    stop.addEventListener('click', stopGeneration);
    document.querySelector('#agent-new').addEventListener('click', () => {
      if (controller) return;
      conversationId = '';
      sessionStorage.removeItem(storageKey);
      messages.replaceChildren();
      const empty = document.createElement('div');
      empty.className = 'agentempty';
      const copy = document.createElement('div');
      const heading = document.createElement('strong');
      heading.textContent = 'New conversation';
      const detail = document.createElement('span');
      detail.textContent = 'Ask a fresh question about the current dashboard.';
      copy.append(heading, detail);
      empty.append(copy);
      messages.append(empty);
      status.textContent = 'Conversation reset locally.';
    });
  })();
  </script>`;
  return shell({
    guilds,
    guild,
    view: 'agent',
    title: 'AI Agent',
    subtitle: 'Ask Dify about aggregate Pulseboard analytics',
    body,
    days: selectedDays,
  });
}

export function renderControls(client, store, selectedGuildId) {
  const { guilds, guild } = selectedGuild(client, selectedGuildId);
  if (!guild) return '<h1>No Discord servers are connected yet.</h1>';
  const settings = store.getSettings(guild.id);
  const auditEvents = store.listAuditEvents?.(guild.id, 15) ?? [];
  const me = guild.members.me;
  const permissionChecks = [
    ['View channels', PermissionFlagsBits.ViewChannel],
    ['Send messages', PermissionFlagsBits.SendMessages],
    ['Embed links', PermissionFlagsBits.EmbedLinks],
    ['Attach files', PermissionFlagsBits.AttachFiles],
    ['Manage roles', PermissionFlagsBits.ManageRoles],
    ['Manage channels', PermissionFlagsBits.ManageChannels],
  ];
  const filterBlock = (kind, ids, options) => `<div class="control"><h2>Excluded ${kind}s</h2>${ids.map((id) => `<div class="item row between"><span>${escapeHtml(options.get(id)?.name ?? options.get(id)?.displayName ?? id)}</span><form method="post" action="/action"><input type="hidden" name="guild" value="${guild.id}"><input type="hidden" name="action" value="filter_remove"><input type="hidden" name="kind" value="${kind}"><input type="hidden" name="id" value="${id}"><button class="button small danger">Remove</button></form></div>`).join('') || '<p class="muted">None</p>'}<form class="row" method="post" action="/action"><input type="hidden" name="guild" value="${guild.id}"><input type="hidden" name="action" value="filter_add"><input type="hidden" name="kind" value="${kind}"><select class="select" name="id">${[...options.values()].filter((item) => item.id !== guild.id).map((item) => `<option value="${item.id}">${escapeHtml(item.name ?? item.displayName ?? item.user?.username ?? item.id)}</option>`).join('')}</select><button class="button primary small">Exclude</button></form></div>`;
  const analytics = settings.analytics;
  const metricOptions = Object.entries(BASE_METRICS)
    .map(([value, label]) => `<option value="${value}">${escapeHtml(label)}</option>`)
    .join('');
  const eventOptions = Object.entries(CUSTOM_EVENT_TYPES)
    .map(([value, label]) => `<option value="${value}">${escapeHtml(label)}</option>`)
    .join('');
  const channelOptions = [...guild.channels.cache.values()]
    .map((channel) => `<option value="${channel.id}">#${escapeHtml(channel.name)}</option>`)
    .join('');
  const roleOptions = [...guild.roles.cache.values()]
    .filter((role) => role.id !== guild.id)
    .map((role) => `<option value="${role.id}">${escapeHtml(role.name)}</option>`)
    .join('');
  const widgetOptions = Object.entries(BUILTIN_WIDGETS)
    .map(([value, definition]) => `<option value="${value}">${escapeHtml(definition.label)}</option>`)
    .join('');
  const dashboardForm = (dashboard, isNew = false) => `<form class="panel stack" method="post" action="/action" data-dashboard-builder>
    <input type="hidden" name="guild" value="${guild.id}"><input type="hidden" name="action" value="dashboard_save"><input type="hidden" name="returnView" value="controls"><input type="hidden" name="returnAnchor" value="dashboards"><input type="hidden" name="widgets" value="${escapeHtml(JSON.stringify(dashboard.widgets ?? []))}">
    <div class="row"><div class="field"><label>Dashboard ID</label><input class="input" name="id" value="${escapeHtml(dashboard.id ?? '')}" pattern="[a-z0-9_-]{1,48}" ${isNew ? '' : 'readonly'} required></div><div class="field" style="flex:1"><label>Name</label><input class="input" name="name" value="${escapeHtml(dashboard.name ?? '')}" maxlength="60" required></div></div>
    <div class="field"><label>Description</label><input class="input" name="description" value="${escapeHtml(dashboard.description ?? '')}" maxlength="160"></div>
    <div class="builderlist">${(dashboard.widgets ?? []).map((widget) => `<div class="builderrow" data-widget-row><span class="drag">↕</span><select class="select" data-widget-id>${widgetOptions.replace(`value="${widget.id}"`, `value="${widget.id}" selected`)}</select><select class="select" data-widget-size><option value="small" ${widget.size === 'small' ? 'selected' : ''}>Small</option><option value="medium" ${widget.size === 'medium' ? 'selected' : ''}>Medium</option><option value="wide" ${widget.size === 'wide' ? 'selected' : ''}>Wide</option></select><span class="row"><button class="button small" type="button" data-move-up aria-label="Move up">↑</button><button class="button small" type="button" data-move-down aria-label="Move down">↓</button><button class="button small danger" type="button" data-remove-widget aria-label="Remove">×</button></span></div>`).join('')}</div>
    <div class="row"><button class="button small" type="button" data-add-widget>+ Add widget</button><button class="button primary">Save dashboard</button>${isNew ? '' : `<a class="button small" href="/?guild=${guild.id}&view=boards&board=${dashboard.id}">Open</a>`}</div>
  </form>`;
  const announcementChannels = [...guild.channels.cache.values()]
    .filter((channel) => (
      channel.type === ChannelType.GuildText
      || channel.type === ChannelType.GuildAnnouncement
    ));
  const selectedAnnouncementChannels = settings.engagement.announcementChannelIds.length
    ? new Set(settings.engagement.announcementChannelIds)
    : new Set(
      announcementChannels
        .filter(isAnnouncementChannelCandidate)
        .map((channel) => channel.id),
    );
  const body = `<nav class="viewtabs settingsnav" aria-label="Settings sections"><a class="active" href="#defaults">Defaults</a><a href="#engagement">Engagement</a><a href="#lifecycle">Lifecycle</a><a href="#dashboards">Dashboards</a><a href="#custom-metrics">Metrics</a><a href="#custom-events">Events</a><a href="#alerts">Alerts</a><a href="#filters">Filters</a><a href="#automation">Automation</a><a href="#health">Health</a></nav>
  <section class="controlgrid" id="defaults"><article class="panel"><div class="panelhead"><div><h2>Dashboard defaults</h2><span class="muted">Time windows, projections, and internal baselines</span></div></div><form class="stack" method="post" action="/action"><input type="hidden" name="guild" value="${guild.id}"><input type="hidden" name="action" value="lookback"><input type="hidden" name="returnAnchor" value="defaults"><div class="field"><label>Default lookback days</label><input class="input" type="number" min="1" max="365" name="lookback" value="${settings.lookback}"></div><button class="button primary">Save lookback</button></form></article><article class="panel"><div class="panelhead"><div><h2>Analytics behavior</h2><span class="muted">All calculations remain local and non-AI</span></div></div><form class="stack" method="post" action="/action"><input type="hidden" name="guild" value="${guild.id}"><input type="hidden" name="action" value="analytics_defaults"><input type="hidden" name="returnAnchor" value="onboarding-role"><div class="row"><div class="field"><label>Forecast horizon days</label><input class="input" type="number" min="1" max="90" name="forecastDays" value="${analytics.forecastDays}"></div><div class="field"><label>Benchmark history days</label><input class="input" type="number" min="7" max="180" name="benchmarkDays" value="${analytics.benchmarkDays}"></div><div class="field"><label>Alert cooldown hours</label><input class="input" type="number" min="1" max="168" name="alertCooldownHours" value="${analytics.alertCooldownHours}"></div></div><div class="field" id="onboarding-role"><label for="onboarding-role-select">Onboarding / verified role</label><select class="select" id="onboarding-role-select" name="onboardingRoleId"><option value="">No role milestone</option>${roleOptions.replace(`value="${analytics.onboardingRoleId}"`, `value="${analytics.onboardingRoleId}" selected`)}</select></div><div class="field"><label>Discord alert channel</label><select class="select" name="alertChannelId"><option value="">Dashboard alerts only</option>${channelOptions.replace(`value="${analytics.alertChannelId}"`, `value="${analytics.alertChannelId}" selected`)}</select></div><button class="button primary">Save analytics defaults</button></form></article></section>
  <div class="sectiontitle" id="engagement"><div><h2>Announcement and event tracking</h2><p>Track per-post reactions and scheduled-event interest without storing message content or member IDs.</p></div></div><section class="panel"><form class="stack" method="post" action="/action"><input type="hidden" name="guild" value="${guild.id}"><input type="hidden" name="action" value="engagement_settings"><input type="hidden" name="returnView" value="controls"><input type="hidden" name="returnAnchor" value="engagement"><div class="field"><label>Channels used for announcements</label><div class="stack">${announcementChannels.map((channel) => `<label class="row"><input type="checkbox" name="announcementChannelIds" value="${channel.id}" ${selectedAnnouncementChannels.has(channel.id) ? 'checked' : ''}> #${escapeHtml(channel.name)}${channel.type === ChannelType.GuildAnnouncement ? ' · Discord Announcement channel' : ''}</label>`).join('') || '<span class="muted">No text channels are currently available.</span>'}</div></div><input type="hidden" name="trackScheduledEvents" value="0"><label class="row"><input type="checkbox" name="trackScheduledEvents" value="1" ${settings.engagement.trackScheduledEvents ? 'checked' : ''}> Track Discord scheduled events and interested users</label><button class="button primary">Save engagement tracking</button></form><p class="forecastnote mt-14">Only checked channels are tracked. Channels named “announcement” or “announcements” are selected automatically until this form is saved. Reaction and interest identities are one-way hashed.</p></section>
  <div class="sectiontitle" id="lifecycle"><div><h2>Lifecycle and “at-risk” rules</h2><p>These definitions control lifecycle counts everywhere in Pulseboard.</p></div></div><section class="panel"><form method="post" action="/action"><input type="hidden" name="guild" value="${guild.id}"><input type="hidden" name="action" value="kpi_settings"><input type="hidden" name="returnView" value="controls"><input type="hidden" name="returnAnchor" value="lifecycle"><div class="definition">${[
    ['activationWindowDays', 'Activation window days', settings.kpis.activationWindowDays, 1, 30],
    ['meaningfulMinActiveDays', 'Meaningful: active days', settings.kpis.meaningfulMinActiveDays, 1, 30],
    ['meaningfulMinMessages', 'Meaningful: messages', settings.kpis.meaningfulMinMessages, 1, 10000],
    ['meaningfulMinVoiceMinutes', 'Meaningful: voice minutes', settings.kpis.meaningfulMinVoiceMinutes, 1, 10000],
    ['activeWindowDays', 'Active through day', settings.kpis.activeWindowDays, 1, 90],
    ['atRiskAfterDays', 'At risk through day', settings.kpis.atRiskAfterDays, 2, 180],
    ['churnedAfterDays', 'Churn after day', settings.kpis.churnedAfterDays, 3, 365],
    ['alertDropPercent', 'Default decline alert %', settings.kpis.alertDropPercent, 1, 100],
  ].map(([name, label, value, min, max]) => `<div class="field"><label>${label}</label><input class="input" type="number" name="${name}" value="${value}" min="${min}" max="${max}" required></div>`).join('')}</div><button class="button primary mt-14">Save lifecycle definitions</button></form><div class="forecastnote mt-14">Active: 0–${settings.kpis.activeWindowDays} inactive days · At risk: ${settings.kpis.activeWindowDays + 1}–${settings.kpis.atRiskAfterDays} · Dormant: ${settings.kpis.atRiskAfterDays + 1}–${settings.kpis.churnedAfterDays} · Churned: more than ${settings.kpis.churnedAfterDays}.</div></section>
  <div class="sectiontitle" id="dashboards"><div><h2>Custom dashboards</h2><p>Create up to eight server dashboards. Reorder widgets with arrows and choose their width.</p></div><a class="button" href="/?guild=${guild.id}&view=boards">Open dashboards</a></div><section class="stack">${analytics.dashboards.map((dashboard) => `${dashboardForm(dashboard)}<form method="post" action="/action" class="row"><input type="hidden" name="guild" value="${guild.id}"><input type="hidden" name="action" value="dashboard_remove"><input type="hidden" name="returnView" value="controls"><input type="hidden" name="returnAnchor" value="dashboards"><input type="hidden" name="id" value="${dashboard.id}"><button class="button small danger">Delete ${escapeHtml(dashboard.name)}</button><span class="muted">Share: /?guild=${guild.id}&amp;view=boards&amp;board=${dashboard.id}</span></form>`).join('')}${analytics.dashboards.length < 8 ? dashboardForm({ id: '', name: '', description: '', widgets: [{ id: 'active_members', size: 'small' }, { id: 'activity_chart', size: 'wide' }] }, true) : ''}</section>
  <div class="sectiontitle" id="custom-metrics"><div><h2>Custom metrics</h2><p>Safe ratio, percentage, per-day, and direct-value calculations—no arbitrary code.</p></div></div><section class="panel">${analytics.customMetrics.map((metric) => `<div class="item"><form class="row" method="post" action="/action"><input type="hidden" name="guild" value="${guild.id}"><input type="hidden" name="action" value="custom_metric_upsert"><input type="hidden" name="returnAnchor" value="custom-metrics"><input type="hidden" name="id" value="${metric.id}"><input class="input" name="name" value="${escapeHtml(metric.name)}" maxlength="60" required><select class="select" name="source">${metricOptions.replace(`value="${metric.source}"`, `value="${metric.source}" selected`)}</select><select class="select" name="operation">${[['value', 'Direct value'], ['ratio', 'Ratio'], ['percentage', 'Percentage'], ['per_day', 'Per day']].map(([value, label]) => `<option value="${value}" ${metric.operation === value ? 'selected' : ''}>${label}</option>`).join('')}</select><select class="select" name="denominator">${metricOptions.replace(`value="${metric.denominator}"`, `value="${metric.denominator}" selected`)}</select><input class="input" type="number" name="decimals" min="0" max="4" value="${metric.decimals}" aria-label="Decimals"><button class="button small">Save</button></form><form method="post" action="/action"><input type="hidden" name="guild" value="${guild.id}"><input type="hidden" name="action" value="custom_metric_remove"><input type="hidden" name="returnAnchor" value="custom-metrics"><input type="hidden" name="id" value="${metric.id}"><button class="button small danger">Remove</button></form></div>`).join('')}<form class="item row" method="post" action="/action"><input type="hidden" name="guild" value="${guild.id}"><input type="hidden" name="action" value="custom_metric_upsert"><input type="hidden" name="returnAnchor" value="custom-metrics"><input class="input" name="id" placeholder="messages-per-member" pattern="[a-z0-9_-]{1,48}" required><input class="input" name="name" placeholder="Messages per active member" maxlength="60" required><select class="select" name="source">${metricOptions}</select><select class="select" name="operation"><option value="value">Direct value</option><option value="ratio">Ratio</option><option value="percentage">Percentage</option><option value="per_day">Per day</option></select><select class="select" name="denominator">${metricOptions}</select><input class="input" type="number" name="decimals" min="0" max="4" value="2" aria-label="Decimals"><button class="button primary">Add metric</button></form></section>
  <div class="sectiontitle" id="custom-events"><div><h2>Custom events</h2><p>Name and filter events derived from activity Pulseboard already records.</p></div></div><section class="panel">${analytics.customEvents.map((event) => `<div class="item"><form class="row" method="post" action="/action"><input type="hidden" name="guild" value="${guild.id}"><input type="hidden" name="action" value="custom_event_upsert"><input type="hidden" name="returnAnchor" value="custom-events"><input type="hidden" name="id" value="${event.id}"><input class="input" name="name" value="${escapeHtml(event.name)}" maxlength="60" required><select class="select" name="type">${eventOptions.replace(`value="${event.type}"`, `value="${event.type}" selected`)}</select><select class="select" name="channelId"><option value="">All channels</option>${channelOptions.replace(`value="${event.channelId}"`, `value="${event.channelId}" selected`)}</select><select class="select" name="roleId"><option value="">Any role</option>${roleOptions.replace(`value="${event.roleId}"`, `value="${event.roleId}" selected`)}</select><button class="button small">Save</button></form><form method="post" action="/action"><input type="hidden" name="guild" value="${guild.id}"><input type="hidden" name="action" value="custom_event_remove"><input type="hidden" name="returnAnchor" value="custom-events"><input type="hidden" name="id" value="${event.id}"><button class="button small danger">Remove</button></form></div>`).join('')}<form class="item row" method="post" action="/action"><input type="hidden" name="guild" value="${guild.id}"><input type="hidden" name="action" value="custom_event_upsert"><input type="hidden" name="returnAnchor" value="custom-events"><input class="input" name="id" placeholder="verified-members" pattern="[a-z0-9_-]{1,48}" required><input class="input" name="name" placeholder="Verified members" maxlength="60" required><select class="select" name="type">${eventOptions}</select><select class="select" name="channelId"><option value="">All channels</option>${channelOptions}</select><select class="select" name="roleId"><option value="">Any role</option>${roleOptions}</select><button class="button primary">Add event</button></form></section>
  <div class="sectiontitle" id="alerts"><div><h2>Custom alerts</h2><p>Display alerts in dashboards and optionally post them to the selected Discord channel.</p></div></div><section class="panel">${analytics.alertRules.map((rule) => `<div class="item"><form class="row" method="post" action="/action"><input type="hidden" name="guild" value="${guild.id}"><input type="hidden" name="action" value="alert_rule_upsert"><input type="hidden" name="returnAnchor" value="alerts"><input type="hidden" name="id" value="${rule.id}"><input class="input" name="name" value="${escapeHtml(rule.name)}" maxlength="60" required><select class="select" name="metric">${metricOptions.replace(`value="${rule.metric}"`, `value="${rule.metric}" selected`)}</select><select class="select" name="operator"><option value="above" ${rule.operator === 'above' ? 'selected' : ''}>Above</option><option value="below" ${rule.operator === 'below' ? 'selected' : ''}>Below</option><option value="change_below" ${rule.operator === 'change_below' ? 'selected' : ''}>Period change below %</option></select><input class="input" type="number" step="0.1" name="threshold" value="${rule.threshold}" required><input type="hidden" name="enabled" value="0"><label class="row"><input type="checkbox" name="enabled" value="1" ${rule.enabled ? 'checked' : ''}> Enabled</label><button class="button small">Save</button></form><form method="post" action="/action"><input type="hidden" name="guild" value="${guild.id}"><input type="hidden" name="action" value="alert_rule_remove"><input type="hidden" name="returnAnchor" value="alerts"><input type="hidden" name="id" value="${rule.id}"><button class="button small danger">Remove</button></form></div>`).join('')}<form class="item row" method="post" action="/action"><input type="hidden" name="guild" value="${guild.id}"><input type="hidden" name="action" value="alert_rule_upsert"><input type="hidden" name="returnAnchor" value="alerts"><input class="input" name="id" placeholder="message-drop" pattern="[a-z0-9_-]{1,48}" required><input class="input" name="name" placeholder="Message activity dropped" maxlength="60" required><select class="select" name="metric">${metricOptions}</select><select class="select" name="operator"><option value="above">Above</option><option value="below">Below</option><option value="change_below" selected>Period change below %</option></select><input class="input" type="number" step="0.1" name="threshold" value="-20" required><input type="hidden" name="enabled" value="0"><label class="row"><input type="checkbox" name="enabled" value="1" checked> Enabled</label><button class="button primary">Add alert</button></form></section>
  <div class="sectiontitle" id="health"><div><h2>System health</h2><p>Equivalent to the main /diagnose checks.</p></div></div><section class="panel"><div class="row">${permissionChecks.map(([name, flag]) => {
    const passed = me?.permissions.has(flag);
    return `<span class="tag ${passed ? 'good' : 'warn'}">${passed ? '✓' : '⚠'} ${name}</span>`;
  }).join('')}<span class="tag good">✓ SQLite connected</span><span class="tag good">✓ ${store.countMemberProfiles?.(guild.id) ?? store.listMemberProfiles?.(guild.id, DASHBOARD_MEMBER_LIMIT, { includeRoleHistory: false }).length ?? 0} member profiles</span></div></section>
  <div class="sectiontitle" id="filters"><h2>Data filters</h2><p>Excluded items stop contributing to newly recorded statistics.</p></div><section class="controlgrid"><article class="panel">${filterBlock('channel', settings.excludedChannels, guild.channels.cache)}</article><article class="panel">${filterBlock('member', settings.excludedMembers, guild.members.cache)}</article><article class="panel">${filterBlock('role', settings.excludedRoles, guild.roles.cache)}</article></section>
  <div class="sectiontitle" id="automation"><h2>Activity roles</h2><p>Automatically add or remove roles from recent activity.</p></div><section class="panel">${settings.statroles.map((rule) => `<div class="item row between"><span><strong>${escapeHtml(guild.roles.cache.get(rule.roleId)?.name ?? rule.roleId)}</strong> · ${rule.threshold} ${rule.metric === 'voice' ? 'voice minutes' : 'messages'} in ${rule.days} days</span><form method="post" action="/action"><input type="hidden" name="guild" value="${guild.id}"><input type="hidden" name="action" value="statrole_remove"><input type="hidden" name="roleId" value="${rule.roleId}"><button class="button small danger">Remove</button></form></div>`).join('') || '<p class="muted">No activity roles configured.</p>'}<form class="row" method="post" action="/action"><input type="hidden" name="guild" value="${guild.id}"><input type="hidden" name="action" value="statrole_set"><select class="select" name="roleId">${[...guild.roles.cache.values()].filter((role) => role.id !== guild.id && role.editable !== false).map((role) => `<option value="${role.id}">${escapeHtml(role.name)}</option>`).join('')}</select><select class="select" name="metric"><option value="messages">Messages</option><option value="voice">Voice minutes</option></select><input class="input" type="number" min="1" name="threshold" value="10" aria-label="Threshold"><input class="input" type="number" min="1" max="365" name="days" value="${settings.lookback}" aria-label="Days"><button class="button primary">Add or update</button></form></section>
  <div class="sectiontitle" id="counters"><h2>Live channel counters</h2><p>Templates support {members}, {messages}, {voice}, and {online}.</p></div><section class="panel">${settings.counters.map((counter) => `<div class="item row between"><span><strong>#${escapeHtml(guild.channels.cache.get(counter.channelId)?.name ?? counter.channelId)}</strong> · <code>${escapeHtml(counter.template)}</code></span><form method="post" action="/action"><input type="hidden" name="guild" value="${guild.id}"><input type="hidden" name="action" value="counter_remove"><input type="hidden" name="channelId" value="${counter.channelId}"><button class="button small danger">Remove</button></form></div>`).join('') || '<p class="muted">No counters configured.</p>'}<form class="row" method="post" action="/action"><input type="hidden" name="guild" value="${guild.id}"><input type="hidden" name="action" value="counter_set"><select class="select" name="channelId">${[...guild.channels.cache.values()].map((channel) => `<option value="${channel.id}">#${escapeHtml(channel.name)}</option>`).join('')}</select><input class="input" name="template" value="Members: {members}" maxlength="100"><button class="button primary">Add or update</button></form></section>
  <div class="sectiontitle" id="audit"><h2>Security audit log</h2><p>Recent administrative command and dashboard actions.</p></div><section class="panel">${auditEvents.map((event) => `<div class="item row between"><span><strong>${escapeHtml(event.action)}</strong> · actor ${escapeHtml(event.actorId)}${event.targetId ? ` · target ${escapeHtml(event.targetId)}` : ''}</span><span class="muted">${escapeHtml(formatDate(event.createdAt))}</span></div>`).join('') || '<p class="muted">No administrative actions recorded yet.</p>'}</section>
  <script>
  document.querySelectorAll('[data-dashboard-builder]').forEach(form=>{
    const list=form.querySelector('.builderlist');const hidden=form.querySelector('[name=widgets]');
    const optionHtml=${JSON.stringify(widgetOptions)};
    const rowHtml=(id='active_members',size='small')=>'<div class="builderrow" data-widget-row><span class="drag">↕</span><select class="select" data-widget-id>'+optionHtml+'</select><select class="select" data-widget-size><option value="small">Small</option><option value="medium">Medium</option><option value="wide">Wide</option></select><span class="row"><button class="button small" type="button" data-move-up>↑</button><button class="button small" type="button" data-move-down>↓</button><button class="button small danger" type="button" data-remove-widget>×</button></span></div>';
    const wire=row=>{row.querySelector('[data-move-up]').onclick=()=>row.previousElementSibling?.before(row);row.querySelector('[data-move-down]').onclick=()=>row.nextElementSibling?.after(row);row.querySelector('[data-remove-widget]').onclick=()=>row.remove()};
    list.querySelectorAll('[data-widget-row]').forEach(wire);
    form.querySelector('[data-add-widget]').onclick=()=>{const shell=document.createElement('div');shell.innerHTML=rowHtml();const row=shell.firstElementChild;list.append(row);wire(row)};
    form.addEventListener('submit',()=>{hidden.value=JSON.stringify([...list.querySelectorAll('[data-widget-row]')].map(row=>({id:row.querySelector('[data-widget-id]').value,size:row.querySelector('[data-widget-size]').value})))});
  });
  </script>`;
  return shell({ guilds, guild, view: 'controls', title: 'Settings', subtitle: 'Customize dashboards, lifecycle rules, metrics, events, alerts, and collection', body });
}

export function renderSql(client, selectedGuildId) {
  const { guilds, guild } = selectedGuild(client, selectedGuildId);
  if (!guild) return '<h1>No Discord servers are connected yet.</h1>';
  const body = `<section class="panel"><div class="panelhead"><div><h2>Read-only SQL workspace</h2><span class="muted">Maximum 250 returned rows. Changes to the database are blocked.</span></div></div><div class="sqlhelp"><button class="queryexample" data-query="SELECT user_id, first_seen, last_message_at, message_count FROM guild_members WHERE guild_id = '${guild.id}' ORDER BY message_count DESC LIMIT 25">Top members</button><button class="queryexample" data-query="SELECT metric_date, messages, voice_seconds, joins, leaves FROM daily_metrics WHERE guild_id = '${guild.id}' ORDER BY metric_date DESC LIMIT 30">Daily metrics</button><button class="queryexample" data-query="SELECT role_id, COUNT(*) AS grants FROM role_history WHERE guild_id = '${guild.id}' GROUP BY role_id ORDER BY grants DESC">Role history</button></div><textarea id="sql" class="sqlbox" spellcheck="false">SELECT user_id, first_seen, last_message_at, message_count
FROM guild_members
WHERE guild_id = '${guild.id}'
ORDER BY message_count DESC
LIMIT 25</textarea><div class="row mt-10"><button id="run" class="button primary">Run query</button><span id="status" class="notice"></span></div><div id="result" class="result"></div></section>
  <script>const guildId=${JSON.stringify(guild.id)};const sql=document.querySelector('#sql');document.querySelectorAll('[data-query]').forEach(button=>button.addEventListener('click',()=>sql.value=button.dataset.query));document.querySelector('#run').addEventListener('click',async()=>{const status=document.querySelector('#status');const result=document.querySelector('#result');status.textContent='Running…';result.innerHTML='';const response=await fetch('/api/guild/'+guildId+'/sql',{method:'POST',headers:{'content-type':'application/json','x-pulseboard-request':'1'},body:JSON.stringify({sql:sql.value})});const data=await response.json();if(!response.ok){status.textContent=data.error||'Query failed';status.className='error';return}status.className='notice';status.textContent=data.rows.length+' rows'+(data.truncated?' (limited)':'');if(!data.columns.length){result.innerHTML='<p class="muted">No rows returned.</p>';return}const esc=value=>String(value??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');result.innerHTML='<div class="tablewrap"><table><thead><tr>'+data.columns.map(column=>'<th>'+esc(column)+'</th>').join('')+'</tr></thead><tbody>'+data.rows.map(row=>'<tr>'+data.columns.map(column=>'<td>'+esc(row[column])+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';});</script>`;
  return shell({ guilds, guild, view: 'sql', title: 'SQL Lab', subtitle: 'Explore your Pulseboard database with safe read-only queries', body });
}

export { escapeHtml };
