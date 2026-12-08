import { jsPDF } from "jspdf";

type RGB = [number, number, number];

// Workpulse Brand Palette (derived directly from portal theme)
const COLORS = {
  deepPlum: [45, 0, 41] as RGB, // #2D0029
  darkRoyal: [59, 7, 100] as RGB, // #3B0764
  primaryPurple: [91, 0, 163] as RGB, // #5B00A3
  brandPurple: [82, 3, 128] as RGB, // #520380
  magenta: [138, 0, 126] as RGB, // #8A007E
  gold: [245, 158, 11] as RGB, // #F59E0B
  sky: [14, 165, 233] as RGB, // #0EA5E9
  emerald: [16, 185, 129] as RGB, // #10B981
  softLavender: [245, 240, 252] as RGB, // #F5F0FC
  tintPurple: [237, 226, 252] as RGB, // #EDE2FC
  borderLavender: [221, 205, 242] as RGB, // #DDCDF2
  darkText: [30, 27, 46] as RGB, // #1E1B2E
  mutedText: [91, 86, 112] as RGB, // #5B5670
  lightMuted: [148, 142, 170] as RGB,
  white: [255, 255, 255] as RGB,
  amberBg: [254, 243, 199] as RGB,
  amberText: [146, 64, 14] as RGB,
  skyBg: [224, 242, 254] as RGB,
  skyText: [7, 89, 133] as RGB,
};

export interface ManualStep {
  title: string;
  detail: string;
}

export interface ManualBullet {
  lead: string;
  text: string;
}

export interface ManualChapter {
  number: string;
  title: string;
  subtitle: string;
  access: string;
  navigation: string;
  summary?: string;
  subsections: Array<{
    heading: string;
    paragraph?: string;
    steps?: ManualStep[];
    bullets?: ManualBullet[];
    callout?: {
      kind: "tip" | "important" | "formula";
      title: string;
      body: string;
    };
    table?: {
      headers: string[];
      rows: string[][];
      colWidths: [number, number];
    };
  }>;
}

export const WORKPULSE_MANUAL_CHAPTERS: ManualChapter[] = [
  {
    number: "01",
    title: "Getting Started, Sign-In & Daily Vision",
    subtitle: "Account access, first-time Super Admin bootstrap, Daily Vision prompt & presence",
    access: "All Authenticated Users",
    navigation: "Sign In (/) -> Dashboard",
    summary:
      "Workpulse is a closed, role-secured workforce operations portal. Public self-registration is disabled—every employee account is provisioned by an authorized Super Admin or Admin.",
    subsections: [
      {
        heading: "1.1 Signing In to Workpulse",
        steps: [
          {
            title: "Open the Workpulse Sign-In Page",
            detail:
              "Navigate to your organization's Workpulse portal URL. Enter your assigned username or work email (for example, alex@workpulse.com) and password, then click Sign In.",
          },
          {
            title: "First-Time Super Admin Bootstrap (Fresh Database Only)",
            detail:
              "When connecting a brand-new database with zero accounts, click Create First Super Admin Account on the login screen, enter Full Name, Email, and a strong password (minimum 8 characters including letters and numbers), and submit.",
          },
          {
            title: "Post-Login Daily Vision Prompt",
            detail:
              "Right after signing in, Workpulse displays the Set your Daily Vision modal. Enter your top focus or goal for the day and click Save Vision to update your Dashboard Daily Vision card immediately—or click Skip for now to keep your existing saved Daily Vision unchanged.",
          },
          {
            title: "Live Availability Check-In",
            detail:
              "If you have not set a live status for the current session, Workpulse prompts you to pick Available, Focused / Deep Work, In a Meeting, Lunch / Break, or Away and choose a duration window for the Battalion live roster.",
          },
        ],
      },
      {
        heading: "1.2 Top Bar, Navigation Sidebar & View-Only Mode",
        bullets: [
          {
            lead: "Collapsible Purple Sidebar",
            text: "Lists only the modules you have permission to view. Modules with View access disabled are automatically hidden from both navigation and direct URLs.",
          },
          {
            lead: "Dual-Timezone Header Clock",
            text: "Displays live IST (India) and ACST/ACDT (Adelaide) times side-by-side along with instant Punch In / Punch Out status, Notification Bell, and your Profile Avatar menu.",
          },
          {
            lead: "View-Only Enforcement",
            text: "If your role has View enabled and Edit disabled for a module, a View-Only Access indicator appears and all Create, Edit, Approve, and Delete actions are locked.",
          },
        ],
      },
    ],
  },
  {
    number: "02",
    title: "Dashboard, Daily Vision, To-Do & Notepad Alerts",
    subtitle: "Shift KPIs, 30-day trends, personal checklist, and audible Notepad reminders",
    access: "Super Admin, Admin, Team Member",
    navigation: "Sidebar -> DASHBOARD",
    subsections: [
      {
        heading: "2.1 Dashboard Views & KPI Cards",
        steps: [
          {
            title: "Switch Between Team View and My Dashboard",
            detail:
              "Admins and Super Admins see both Team View (team attendance, active members, pending task/leave approvals, activity stream) and My Dashboard (personal shift timer, monthly hours, attendance %, and tasks). Team Members open directly to My Dashboard.",
          },
          {
            title: "Update Daily Vision Anytime",
            detail:
              "On your Daily Vision card, click Edit Vision to refine your focus statement or check today's priorities. Changes save directly to your account profile in PostgreSQL.",
          },
          {
            title: "Review 30-Day Attendance Trends",
            detail:
              "Inspect the interactive 30-day attendance chart showing daily presence rates, logged hours, and leave days across your team or personal record.",
          },
        ],
      },
      {
        heading: "2.2 Personal To-Do List & Swipeable Colorful Notepad",
        steps: [
          {
            title: "Toggle Between To-Do and Notepad",
            detail:
              "Use the Notepad / To-Do button in the card header (or swipe horizontally across the card) to switch between your private daily checklist and your ruled spiral Notepad.",
          },
          {
            title: "Customize Ink & Paper Colors",
            detail:
              "In Notepad view, choose from 7 ink colors (Charcoal, Royal Purple, Crimson, Cobalt, Forest Green, Burnt Orange, Magenta) and 5 ruled paper themes (Buttercream, Lavender, Mint Leaf, Peach Cream, Sky Note).",
          },
          {
            title: "Create Notes with Audible Date & Time Reminders",
            detail:
              "Type your note, click Remind to optionally add a short Title and pick a Date & Time, and click Add. You can also click the Bell icon on any saved note to set, edit, or clear its reminder.",
          },
          {
            title: "Configure Sound Alerts & Test Sound",
            detail:
              "Ensure Sound ON is active in the Notepad header (default ON), and click Test Sound once to preview the built-in Web Audio chime and grant browser audio/notification permission. Individual notes can also be muted/unmuted via their speaker icon.",
          },
          {
            title: "Respond to Global Reminder Popups Anywhere in Workpulse",
            detail:
              "Workpulse monitors your reminders every 10 seconds across every page (Tasks, Battalion, Messages, etc.). When due, the chime plays and a top-right Reminder Due card appears with Snooze 5 min (reschedules +5 minutes) and Dismiss buttons.",
          },
        ],
      },
    ],
  },
  {
    number: "03",
    title: "Owner's Executive Dashboard, Companies & Initiatives",
    subtitle: "Executive command center for organization health, companies, and initiatives",
    access: "Super Admin (or per Role Matrix)",
    navigation: "Sidebar -> Owner's Dashboard",
    subsections: [
      {
        heading: "3.1 Executive Command Workflows",
        steps: [
          {
            title: "Monitor Organization-Wide KPIs",
            detail:
              "View active workforce count, live punched-in headcount, task completion rates, pending EODs, leave requests, and overall operational velocity from one executive screen.",
          },
          {
            title: "Manage Portfolio Companies / Verticals",
            detail:
              "Click Add Company / Vertical to register a business unit (Name, Code, Vertical, Description, and Assigned Team Members). Use Edit or Delete icons on any company card to update membership.",
          },
          {
            title: "Create & Track Strategic Initiatives",
            detail:
              "Click Add Initiative, link it to a company (or Organization-Wide), assign an Initiative Lead, set a Target Date and Progress %, and track completion milestones.",
          },
          {
            title: "Inspect Team & Employee Drilldowns",
            detail:
              "Switch between the Teams and Employees directory tabs, search any staff member, and open their detailed drilldown across Tasks, EODs, Attendance, and Leaves.",
          },
        ],
      },
    ],
  },
  {
    number: "04",
    title: "Tasks, Planner & Monthly Reviews",
    subtitle: "Deliverables across Today/Weekly/Monthly/Quarterly cycles, proofs & reviews",
    access: "Super Admin, Admin, Team Member",
    navigation: "Sidebar -> Tasks  |  Monthly Reviews",
    subsections: [
      {
        heading: "4.1 Creating, Filtering & Completing Tasks",
        steps: [
          {
            title: "Choose Your Planner Tab",
            detail:
              "Navigate between Team Tasks (admins), My Tasks, Weekly planner, and Proofs gallery. Filter by status, priority, assignee, or target due date.",
          },
          {
            title: "Create or Assign a Task",
            detail:
              "Click New Task, enter Title, Description, Assignee (yourself or a team member), Priority, Category/Cycle (Today, Weekly, Monthly, Quarterly), Start Date, and Target Due Date.",
          },
          {
            title: "Submit Completion Proof",
            detail:
              "Before punching out on a workday, open an assigned task and click Submit Proof. Attach a verification link, note, or deliverable evidence and submit for manager review.",
          },
          {
            title: "Admin Proof Review Workflow",
            detail:
              "Admins open submitted proofs and choose Approve (marks task Approved and counts toward performance metrics) or Request Revision with review feedback.",
          },
        ],
      },
      {
        heading: "4.2 Monthly Reviews & Reflection (/reviews)",
        steps: [
          {
            title: "Open Monthly Reviews",
            detail:
              "Select the target month. Workpulse automatically compiles your completed/approved tasks and EOD reports from that month into a draft summary.",
          },
          {
            title: "Submit Monthly Reflection",
            detail:
              "Click Submit / Update Review and fill in Hits of the Month, Misses, Future Targets, and Employee Requirements. Admins can inspect all team submissions under Team Reviews.",
          },
        ],
      },
    ],
  },
  {
    number: "05",
    title: "Attendance Hub, GPS Geofencing & Monthly Target Hours",
    subtitle: "Geofenced punch in/out, informational late-by timing & monthly target calculation",
    access: "Super Admin, Admin, Team Member",
    navigation: "Sidebar -> Attendance",
    subsections: [
      {
        heading: "5.1 Daily Punch In & Punch Out Workflow",
        steps: [
          {
            title: "Punch In with GPS Verification",
            detail:
              "Click Punch in today on the Dashboard header or Attendance Hub. Allow browser location access—Workpulse verifies your coordinates against all enabled office geofence radii configured in Settings.",
          },
          {
            title: "Informational Late-By Timing & Anytime Punch-Out",
            detail:
              "If you punch in after your assigned shift start time, Workpulse displays your exact late-by duration (e.g., Late by 2h 32m) as an informational notice in your header pill, dashboard, and attendance records. Punch-out is never blocked—you can click Punch out at any time.",
          },
          {
            title: "Complete Day via EOD Dialog",
            detail:
              "Clicking Punch out opens the End-of-Day submission dialog so your daily report and final shift hours are recorded together.",
          },
        ],
        callout: {
          kind: "formula",
          title: "How Workpulse Calculates Monthly Target Hours",
          body: "1. Count all Monday-to-Friday weekdays in the selected calendar month (Saturdays and Sundays are excluded).\n2. Subtract any official Company Holiday falling on a Monday-Friday weekday (each weekday holiday deducts 8.0 hours).\n3. Monthly Target Hours = Remaining Working Weekdays x 8 hours. (Personal approved leaves do NOT lower the target—only company holidays do.)\n4. Attendance Rate % = min(100, round((Total Logged Hours / Monthly Target Hours) x 100)).",
        },
      },
      {
        heading: "5.2 Checking Monthly Target Hours & Team Roster",
        bullets: [
          {
            lead: "Check Your Own Target",
            text: "Open Attendance -> Monthly View tab (Team Members land here automatically). The Total hours and Attendance rate summary cards show your logged hours versus your monthly target (e.g., 160h target with -8h holidays).",
          },
          {
            lead: "Check Another Employee's Target (Admins)",
            text: "In Attendance -> Monthly View, pick any employee from the Viewing dropdown—or click Calendar next to their row in Daily Roster—and use the < / > arrows to browse months.",
          },
          {
            lead: "Send Punch Reminders (Admins)",
            text: "On the Daily Roster tab, select missing employees via row checkboxes and click Send Reminder to dispatch instant portal alerts.",
          },
        ],
      },
    ],
  },
  {
    number: "06",
    title: "End-of-Day (EOD) & Performance Progress Reports",
    subtitle: "Daily work logging, PDF exports, automated EOM scorecards & live analytics",
    access: "Super Admin, Admin, Team Member",
    navigation: "Sidebar -> EOD Reports  |  Progress Reports",
    subsections: [
      {
        heading: "6.1 End-of-Day (EOD) Reports (/eod)",
        steps: [
          {
            title: "Submit Your Daily EOD Report",
            detail:
              "EOD reports are submitted during Punch Out or via the EOD Reports page. Record Tasks Completed Today, Blockers / Challenges, Plan for Tomorrow, and Hours Worked.",
          },
          {
            title: "Filter, Edit & Export PDF",
            detail:
              "Filter reports by employee or date, edit an existing day's report (when Edit permission is enabled), or export clean individual/team EOD PDF summaries.",
          },
        ],
      },
      {
        heading: "6.2 Performance & Progress Reports (/reports)",
        bullets: [
          {
            lead: "End of Month Report Tab",
            text: "Automatically evaluates each employee using weighted metrics: 40% Task Completion + 30% Attendance + 20% EOD Compliance + 10% Proof Verification, producing an A+ to D grade, strengths, and recommendations.",
          },
          {
            lead: "Scorecard & Export",
            text: "Click any employee row to open their individual performance scorecard, export the full monthly dataset to CSV, or generate an Official PDF / Print report.",
          },
          {
            lead: "Live Analytics Tab",
            text: "Switch to Live Analytics to inspect rolling 7-day, 30-day, or 90-day hours logged and completion percentages across active staff.",
          },
        ],
      },
    ],
  },
  {
    number: "07",
    title: "Battalion Squads & Live Availability",
    subtitle: "Real-time presence windows, focus modes, and squad coordination",
    access: "Super Admin, Admin, Team Member",
    navigation: "Sidebar -> Battalion",
    subsections: [
      {
        heading: "7.1 Live Status & Squad Coordination",
        steps: [
          {
            title: "Set & Update Your Live Presence",
            detail:
              "Click Update Status in Battalion (or the live status badge in the sidebar) to broadcast Available, Focused / Deep Work, In a Meeting, Lunch / Break, or Away with an expiry timer and optional custom note.",
          },
          {
            title: "Monitor Live Team Availability",
            detail:
              "View active teammates grouped by live status, see remaining status timers, and filter by name, department, or availability before initiating handoffs or meetings.",
          },
          {
            title: "Create & Manage Battalion Squads",
            detail:
              "Authorized users can click New Squad, define a squad name and mission description, add cross-functional members, and track real-time squad readiness.",
          },
        ],
      },
    ],
  },
  {
    number: "08",
    title: "Meetings",
    subtitle:
      "Meeting scheduler with targeted invites & 15-min reminders, plus multilingual audio capture, document parsing, CMS editor, stamps & sharing",
    access: "Super Admin, Admin, Team Member",
    navigation: "Sidebar -> Meetings",
    subsections: [
      {
        heading: "8.1 Scheduling Meetings & Creating Minutes of the Meeting (MOM)",
        steps: [
          {
            title: "Schedule a Meeting (+ Icon) & Create MOM",
            detail:
              "Use the Scheduler + button to schedule a meeting with Meeting Name, Topic, Time, Place, Meeting Link, Invited Members, and Schedule Date & Time (sending targeted invites and 15-min reminders), or click Create MOM to record live multilingual audio or upload audio/PDF/Word documents.",
          },
          {
            title: "Edit Content & Action Items",
            detail:
              "Use the built-in CMS rich-text editor to refine meeting notes, attendees, and department metadata. Add structured Action Items with Action Description, Owner, Deadline, and Status.",
          },
          {
            title: "Apply Letterhead, Stamps & Signatures",
            detail:
              "Toggle official company letterhead (header or watermark mode) and place authorized brand stamps or digital signatures directly onto the document canvas.",
          },
          {
            title: "Share & Export",
            detail:
              "Set visibility to Private or Shared with team members, and export the finalized Minutes of Meeting to PDF or Word format with one click.",
          },
        ],
      },
    ],
  },
  {
    number: "09",
    title: "Messages, Team Channels & Support Tickets",
    subtitle: "1:1 chats, group channels, company broadcasts, attachments & helpdesk",
    access: "Super Admin, Admin, Team Member",
    navigation: "Sidebar -> Messages  |  Support Tickets",
    subsections: [
      {
        heading: "9.1 Team Inbox & Messaging (/messages)",
        steps: [
          {
            title: "Filter Inbox Conversations",
            detail:
              "Use the inbox tabs (All, Direct, Channels, Announce), search bar, Unread toggle, or Mark All Read to manage conversations efficiently.",
          },
          {
            title: "Start Direct Chats, Channels & Broadcasts",
            detail:
              "Click Direct Chat for 1:1 messaging, New Channel to create a squad/project channel and invite teammates, or (for Admins) New Announcement to broadcast an official notice to all active users.",
          },
          {
            title: "Attach Media & Documents",
            detail:
              "Click the + paperclip button in the composer to upload photos, videos, audio clips, PDFs, or Word/Excel/PowerPoint files (up to 10 MB per file), or use Quick Reply chips.",
          },
        ],
      },
      {
        heading: "9.2 Support Tickets (/tickets)",
        steps: [
          {
            title: "Raise a Support Ticket",
            detail:
              "Open Support Tickets and click Raise Ticket. Enter Subject, Category, Priority, and Description to submit a tracked helpdesk request.",
          },
          {
            title: "Track Status & Collaborate",
            detail:
              "Tickets flow through Created -> Open -> Waiting Employee -> Closed. Admins can add public replies or internal-only staff notes hidden from regular members.",
          },
        ],
      },
    ],
  },
  {
    number: "10",
    title: "Vault / Credentials Management",
    subtitle: "Client-side AES encrypted storage for passwords, keys & team sharing",
    access: "Super Admin, Admin, Team Member",
    navigation: "Sidebar -> Vault",
    subsections: [
      {
        heading: "10.1 Managing Encrypted Credentials",
        steps: [
          {
            title: "Store a Personal or Shared Credential",
            detail:
              "Click New Vault Item, enter Title, Category, Username/Secret Payload, and optionally set an extra Unlock Password. Use the built-in Random Password Generator for strong credentials.",
          },
          {
            title: "Filter Vault Sections",
            detail:
              "Switch between All, Inbox (credentials shared with you), Personal (private secrets), and Sent (items you shared with teammates).",
          },
          {
            title: "Decrypt, Copy & Share Securely",
            detail:
              "Click Unlock / Reveal (entering the item password if protected) to view or copy secrets, and mark received credentials as Checked once verified.",
          },
        ],
      },
    ],
  },
  {
    number: "11",
    title: "Leave Management & Company Holidays",
    subtitle: "Applying for Casual/Sick leave, balances, approvals & holiday hour credits",
    access: "Super Admin, Admin, Team Member",
    navigation: "Sidebar -> Leave Requests  |  Holidays",
    subsections: [
      {
        heading: "11.1 Leave Requests (/leave)",
        steps: [
          {
            title: "Apply for Leave",
            detail:
              "Click Apply for Leave, select Leave Type (Casual Leave or Sick Leave), pick Start and End Dates, enter a Reason, and submit. Your remaining CL and SL balances appear at the top.",
          },
          {
            title: "Approve or Reject Team Requests (Admins)",
            detail:
              "On the Team Requests tab, review pending requests and click Approve or Reject. Reporting admins can also act directly via secure email approval links when SMTP is configured.",
          },
        ],
      },
      {
        heading: "11.2 Company Holidays (/holidays)",
        bullets: [
          {
            lead: "Official Holiday Calendar",
            text: "Displays all observed company holidays by month/year with Target Hours Credit indicators.",
          },
          {
            lead: "Automatic 8-Hour Target Deduction",
            text: "Each holiday falling on a Monday-Friday weekday automatically reduces every employee's monthly target expected hours by 8.0 hours.",
          },
        ],
      },
    ],
  },
  {
    number: "12",
    title: "Leads & Leaderboard Recognition",
    subtitle: "Lead dataset publishing, visibility/lock controls & team recognition",
    access: "Super Admin, Admin, Team Member",
    navigation: "Sidebar -> Leads  |  Leaderboard",
    subsections: [
      {
        heading: "12.1 Leads Management (/leads)",
        steps: [
          {
            title: "Upload & Tag Datasets",
            detail:
              "Authorized admins click Upload Lead Dataset to register a lead list with Name, Source, Record Count, Description, Tags, and Visibility (Public or Private).",
          },
          {
            title: "Control Access & Locking",
            detail:
              "Toggle dataset visibility between Public (visible to all team members) and Private (admin-only), or lock a dataset to prevent further edits.",
          },
        ],
      },
      {
        heading: "12.2 Leaderboard & Recognition (/leaderboard)",
        bullets: [
          {
            lead: "Performance Rankings",
            text: "Ranks active team members based on completed deliverables, verified proofs, and consistency.",
          },
          {
            lead: "Recognise a Team Member",
            text: "Admins can click Recognise to issue an official award badge, citation reason, and highlight quote displayed on the team recognition board.",
          },
        ],
      },
    ],
  },
  {
    number: "13",
    title: "Team Accounts, Module Access Matrix & Audit Logs",
    subtitle: "User provisioning, 15-module View/Edit permissions, overrides & audit trail",
    access: "Super Admin (and Admins per matrix)",
    navigation: "Team & Accounts | Roles | Audit Logs",
    subsections: [
      {
        heading: "13.1 Team & Accounts (/team)",
        steps: [
          {
            title: "Create New User Accounts",
            detail:
              "Click New Account, provide Full Name, Username, Email, Password, Role (Admin or Team Member), Department, Designation, Reporting Manager, and Leave Balances (CL/SL).",
          },
          {
            title: "Edit Accounts, Reset Passwords & Deactivate",
            detail:
              "Update employee reporting lines, shift/policy badges, activate/deactivate accounts, or reset user passwords directly from the Team & Accounts or Roles & Permissions tabs.",
          },
        ],
      },
      {
        heading: "13.2 Module Access Control Matrix (/roles)",
        paragraph:
          "Only Super Admins can modify the Module Access Control Matrix. Permissions are persisted in PostgreSQL across all 15 Workpulse modules:",
        table: {
          headers: ["Rule / Feature", "How It Works in Workpulse"],
          rows: [
            [
              "Super Admin Lock",
              "Super Admin always holds full View + Edit access across all 15 modules and cannot be restricted.",
            ],
            [
              "Smart Checkboxes",
              "Checking Edit automatically checks View. Unchecking View automatically unchecks Edit and revokes module access.",
            ],
            [
              "Scope Selector",
              "Keep Scope on Default Role Permissions to configure Admin and Team Member defaults, or pick a specific user to apply Per-User Overrides.",
            ],
            [
              "View-Only Enforcement",
              "When View = ON and Edit = OFF, users can open the module with a View-Only Access badge, while all Create/Edit/Approve/Delete buttons and write APIs (403 Forbidden) are blocked.",
            ],
            [
              "Save Permissions",
              "Click Save Permissions to persist updates immediately to PostgreSQL and sync active user sessions.",
            ],
          ],
          colWidths: [45, 133],
        },
      },
      {
        heading: "13.3 Audit Logs (/audit)",
        paragraph:
          "Provides a searchable, chronological activity trail recording logins, password changes, permission updates, account edits, channel creations, announcements, and administrative actions.",
      },
    ],
  },
  {
    number: "14",
    title: "Addy AI Assistant & Portal Settings",
    subtitle: "In-portal assistant, profile, SMTP mail, branding & GPS geofencing",
    access: "All Users (Admin for Branding & Geofence)",
    navigation: "Floating Addy Widget | Sidebar -> Settings",
    subsections: [
      {
        heading: "14.1 Addy AI Assistant",
        paragraph:
          "Click the floating Addy AI Assistant button in the bottom-right corner from any page to ask questions about tasks, attendance rules, EOD submissions, leave policies, or how to use any Workpulse feature.",
      },
      {
        heading: "14.2 Settings Tabs (/settings)",
        table: {
          headers: ["Settings Tab", "Key Actions & Configuration"],
          rows: [
            [
              "Profile & Security",
              "Update avatar photo, Full Name, Email, Designation, Daily Vision, and Password; check live PostgreSQL persistence status; view or download this Workpulse User Manual (PDF).",
            ],
            [
              "Integrations",
              "Configure personal SMTP email host, port, credentials, and sender settings for automated notifications and email approvals.",
            ],
            [
              "Portal Branding (Admin)",
              "Upload custom organization logo (PNG/JPG/SVG), set Organization Name, Tagline, Primary Color, Accent Color, and Portal Font Family.",
            ],
            [
              "Office & Shift (Admin)",
              "Configure Standard Shift Login/Logout Times, toggle Late Arrival Carry-Over, and manage multiple GPS Office Geofence branches (Latitude, Longitude, Allowed Radius in meters, or Use Current GPS).",
            ],
          ],
          colWidths: [48, 130],
        },
        callout: {
          kind: "tip",
          title: "Quick Daily Checklist for Every Team Member",
          body: "1. Sign in and confirm your Daily Vision & Live Battalion Status.\n2. Click Punch in today from inside an approved office geofence.\n3. Work on assigned tasks, set Notepad reminders for key follow-ups, and upload task completion proofs.\n4. Click Punch out after completing your shift window and submit your End-of-Day (EOD) report.",
        },
      },
    ],
  },
];

interface TocEntry {
  number: string;
  title: string;
  subtitle: string;
  page: number;
}

class WorkpulseManualBuilder {
  public doc: jsPDF;
  public readonly pageW = 210; // A4 mm
  public readonly pageH = 297;
  public readonly marginL = 16;
  public readonly marginR = 16;
  public readonly contentW = 210 - 32;
  public readonly topY = 24;
  public readonly bottomY = 278;
  public y = 24;
  public tocEntries: TocEntry[] = [];

  constructor() {
    // Use compress: false for maximum cross-viewer compatibility (Edge PDFium, Acrobat, Chrome, macOS Preview)
    this.doc = new jsPDF({
      orientation: "portrait",
      unit: "mm",
      format: "a4",
      compress: false,
    });
  }

  private setFill(c: RGB) {
    this.doc.setFillColor(c[0], c[1], c[2]);
  }

  private setDraw(c: RGB) {
    this.doc.setDrawColor(c[0], c[1], c[2]);
  }

  private setText(c: RGB) {
    this.doc.setTextColor(c[0], c[1], c[2]);
  }

  public drawWorkpulseMark(cx: number, cy: number, size: number, lightBg = false) {
    const r = size / 2;
    this.setFill(lightBg ? COLORS.primaryPurple : COLORS.white);
    this.doc.roundedRect(cx - r, cy - r, size, size, size * 0.24, size * 0.24, "F");

    this.setDraw(lightBg ? COLORS.tintPurple : COLORS.primaryPurple);
    this.doc.setLineWidth(0.5);
    this.doc.roundedRect(
      cx - r + 1.1,
      cy - r + 1.1,
      size - 2.2,
      size - 2.2,
      size * 0.2,
      size * 0.2,
      "S",
    );

    const strokeCol = lightBg ? COLORS.white : COLORS.primaryPurple;
    this.setDraw(strokeCol);
    this.doc.setLineWidth(Math.max(0.8, size * 0.085));
    const pts: Array<[number, number]> = [
      [cx - r * 0.68, cy + r * 0.08],
      [cx - r * 0.36, cy + r * 0.08],
      [cx - r * 0.18, cy - r * 0.44],
      [cx + r * 0.04, cy + r * 0.48],
      [cx + r * 0.24, cy - r * 0.22],
      [cx + r * 0.4, cy + r * 0.08],
      [cx + r * 0.68, cy + r * 0.08],
    ];
    for (let i = 0; i < pts.length - 1; i++) {
      this.doc.line(pts[i]![0], pts[i]![1], pts[i + 1]![0], pts[i + 1]![1]);
    }

    this.setFill(COLORS.gold);
    this.doc.circle(cx + r * 0.48, cy - r * 0.45, Math.max(0.9, size * 0.08), "F");
  }

  public addCoverPage() {
    this.setFill(COLORS.deepPlum);
    this.doc.rect(0, 0, this.pageW, this.pageH, "F");

    this.setFill(COLORS.darkRoyal);
    this.doc.triangle(0, 0, this.pageW, 0, this.pageW, 130, "F");

    this.setFill(COLORS.primaryPurple);
    this.doc.triangle(0, 210, this.pageW, 150, this.pageW, 297, "F");

    this.setFill(COLORS.magenta);
    this.doc.rect(0, 0, 7, this.pageH, "F");

    this.setFill(COLORS.gold);
    this.doc.rect(20, 24, 34, 2.2, "F");

    this.drawWorkpulseMark(30, 44, 18, false);
    this.setText(COLORS.white);
    this.doc.setFont("helvetica", "bold");
    this.doc.setFontSize(22);
    this.doc.text("WORKPULSE", 43, 43);
    this.setText(COLORS.tintPurple);
    this.doc.setFont("helvetica", "normal");
    this.doc.setFontSize(9.5);
    this.doc.text("UNIFIED WORKFORCE OPERATIONS & TEAM HUB", 43, 49.5);

    this.setFill(COLORS.primaryPurple);
    this.setDraw(COLORS.gold);
    this.doc.setLineWidth(0.35);
    this.doc.roundedRect(20, 74, 72, 8.5, 4.2, 4.2, "FD");
    this.setText(COLORS.gold);
    this.doc.setFont("helvetica", "bold");
    this.doc.setFontSize(8.5);
    this.doc.text("COMPLETE PORTAL USER MANUAL", 25, 79.6);

    this.setText(COLORS.white);
    this.doc.setFont("helvetica", "bold");
    this.doc.setFontSize(34);
    this.doc.text("Workpulse", 20, 102);
    this.doc.setFontSize(27);
    this.doc.text("User & Operations", 20, 115);
    this.doc.text("Manual", 20, 127);

    this.setText(COLORS.tintPurple);
    this.doc.setFont("helvetica", "normal");
    this.doc.setFontSize(12);
    const subLines = this.doc.splitTextToSize(
      "Step-by-step instructions covering every Workpulse module, role capability, workflow, and administrative setting for Super Admins, Admins, and Team Members.",
      158,
    );
    this.doc.text(subLines, 20, 141);

    const cards = [
      {
        title: "15 Core Modules",
        desc: "Dashboard, Owner Command Center, Tasks, Attendance, EOD, Battalion, MOM, Vault, Leave, Audit & Settings.",
        accent: COLORS.gold,
      },
      {
        title: "3 Role Tiers + Custom Overrides",
        desc: "Dedicated guides for Super Admin, Admin, and Team Member permissions including View-Only vs. Full Edit controls.",
        accent: COLORS.sky,
      },
      {
        title: "Real-Time Workflows",
        desc: "GPS Geofenced Punch-In, Audible Notepad Reminders, Multilingual MOM, Encrypted Vault & Addy AI Assistant.",
        accent: COLORS.emerald,
      },
    ];

    let cardY = 172;
    for (const c of cards) {
      this.setFill([62, 12, 99]);
      this.setDraw([112, 42, 165]);
      this.doc.setLineWidth(0.35);
      this.doc.roundedRect(20, cardY, 170, 22, 3, 3, "FD");

      this.setFill(c.accent);
      this.doc.rect(20, cardY, 3, 22, "F");

      this.setText(COLORS.white);
      this.doc.setFont("helvetica", "bold");
      this.doc.setFontSize(10.5);
      this.doc.text(c.title, 28, cardY + 8);

      this.setText(COLORS.tintPurple);
      this.doc.setFont("helvetica", "normal");
      this.doc.setFontSize(9);
      const descLines = this.doc.splitTextToSize(c.desc, 156);
      this.doc.text(descLines, 28, cardY + 14);
      cardY += 26;
    }

    this.setDraw([120, 60, 165]);
    this.doc.setLineWidth(0.3);
    this.doc.line(20, 268, 190, 268);

    this.setText(COLORS.white);
    this.doc.setFont("helvetica", "bold");
    this.doc.setFontSize(9.5);
    this.doc.text("Workpulse Platform Documentation", 20, 276);

    this.setText(COLORS.tintPurple);
    this.doc.setFont("helvetica", "normal");
    this.doc.setFontSize(8.5);
    this.doc.text("Edition 2.0  -  Covers All Portal Modules & Access Controls", 20, 282);
  }

  public addBlankTocPage() {
    this.doc.addPage();
    this.y = this.topY;
  }

  public ensureSpace(neededMm: number) {
    if (this.y + neededMm > this.bottomY) {
      this.doc.addPage();
      this.y = this.topY;
    }
  }

  public startModuleSection(
    number: string,
    title: string,
    subtitle: string,
    rolesLabel: string,
    routeLabel: string,
    forceNewPage = false,
  ) {
    this.doc.setFont("helvetica", "bold");
    this.doc.setFontSize(7.8);
    const metaText = `Access: ${rolesLabel}  |  Navigation: ${routeLabel}`;
    const metaLines = this.doc.splitTextToSize(metaText, this.contentW - 14) as string[];
    const bannerH = 21 + metaLines.length * 3.8;

    if (forceNewPage && this.y > this.topY + 4) {
      this.doc.addPage();
      this.y = this.topY;
    } else {
      this.ensureSpace(bannerH + 20);
    }

    const pageNum = this.doc.getNumberOfPages();
    this.tocEntries.push({ number, title, subtitle, page: pageNum });

    this.setFill(COLORS.softLavender);
    this.setDraw(COLORS.borderLavender);
    this.doc.setLineWidth(0.35);
    this.doc.roundedRect(this.marginL, this.y, this.contentW, bannerH, 3, 3, "FD");

    this.setFill(COLORS.primaryPurple);
    this.doc.roundedRect(this.marginL, this.y, 4, bannerH, 1.5, 1.5, "F");

    this.setFill(COLORS.primaryPurple);
    this.doc.roundedRect(this.marginL + 8, this.y + 4, 13, 6.5, 2, 2, "F");
    this.setText(COLORS.white);
    this.doc.setFont("helvetica", "bold");
    this.doc.setFontSize(8.5);
    this.doc.text(number, this.marginL + 14.5, this.y + 8.6, { align: "center" });

    this.setText(COLORS.deepPlum);
    this.doc.setFont("helvetica", "bold");
    this.doc.setFontSize(13.2);
    this.doc.text(title, this.marginL + 24, this.y + 9);

    this.setText(COLORS.mutedText);
    this.doc.setFont("helvetica", "normal");
    this.doc.setFontSize(8.8);
    this.doc.text(subtitle, this.marginL + 8, this.y + 15.3);

    this.setText(COLORS.magenta);
    this.doc.setFont("helvetica", "bold");
    this.doc.setFontSize(7.8);
    this.doc.text(metaLines, this.marginL + 8, this.y + 20.6);

    this.y += bannerH + 5;
  }

  public addSubheading(text: string) {
    this.ensureSpace(14);
    this.setText(COLORS.primaryPurple);
    this.doc.setFont("helvetica", "bold");
    this.doc.setFontSize(11);
    this.doc.text(text, this.marginL, this.y);
    this.y += 2;
    this.setDraw(COLORS.borderLavender);
    this.doc.setLineWidth(0.25);
    this.doc.line(this.marginL, this.y, this.marginL + this.contentW, this.y);
    this.y += 5;
  }

  public addParagraph(text: string, spaceAfter = 3.5) {
    this.doc.setFont("helvetica", "normal");
    this.doc.setFontSize(9.5);
    const lines = this.doc.splitTextToSize(text, this.contentW);
    const height = lines.length * 4.5 + spaceAfter;
    this.ensureSpace(height);
    this.setText(COLORS.darkText);
    this.doc.text(lines, this.marginL, this.y);
    this.y += lines.length * 4.5 + spaceAfter;
  }

  public addSteps(steps: ManualStep[]) {
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i]!;
      this.doc.setFont("helvetica", "bold");
      this.doc.setFontSize(9.3);
      const titleLines = this.doc.splitTextToSize(step.title, this.contentW - 11);
      this.doc.setFont("helvetica", "normal");
      this.doc.setFontSize(9);
      const detailLines = this.doc.splitTextToSize(step.detail, this.contentW - 11);

      const boxH = titleLines.length * 4.3 + detailLines.length * 4.2 + 3.2;
      this.ensureSpace(boxH);

      this.setFill(COLORS.primaryPurple);
      this.doc.circle(this.marginL + 3.5, this.y - 1.1, 3.1, "F");
      this.setText(COLORS.white);
      this.doc.setFont("helvetica", "bold");
      this.doc.setFontSize(8);
      this.doc.text(String(i + 1), this.marginL + 3.5, this.y - 0.1, { align: "center" });

      this.setText(COLORS.darkText);
      this.doc.setFont("helvetica", "bold");
      this.doc.setFontSize(9.3);
      this.doc.text(titleLines, this.marginL + 9.5, this.y);
      this.y += titleLines.length * 4.3;

      this.setText(COLORS.mutedText);
      this.doc.setFont("helvetica", "normal");
      this.doc.setFontSize(9);
      this.doc.text(detailLines, this.marginL + 9.5, this.y);
      this.y += detailLines.length * 4.2 + 2.8;
    }
    this.y += 1.5;
  }

  public addBullets(items: ManualBullet[]) {
    for (const item of items) {
      const startX = this.marginL + 6.5;
      const maxW = this.contentW - 7;

      if (item.lead) {
        const leadStr = `${item.lead}:`;
        this.doc.setFont("helvetica", "bold");
        this.doc.setFontSize(9.2);
        const leadGap = 1.4;
        const leadW = this.doc.getTextWidth(leadStr) + leadGap;

        this.doc.setFont("helvetica", "normal");
        this.doc.setFontSize(9.2);
        const words = item.text.split(/\s+/);
        let firstLine = "";
        let idx = 0;
        const availW = maxW - leadW;
        while (idx < words.length) {
          const candidate = firstLine ? `${firstLine} ${words[idx]}` : words[idx]!;
          if (this.doc.getTextWidth(candidate) <= availW) {
            firstLine = candidate;
            idx++;
          } else {
            break;
          }
        }
        const remainingText = words.slice(idx).join(" ");
        const extraLines = remainingText ? this.doc.splitTextToSize(remainingText, maxW) : [];
        const totalLines = 1 + extraLines.length;
        const h = totalLines * 4.3 + 2.0;
        this.ensureSpace(h);

        this.setFill(COLORS.magenta);
        this.doc.circle(this.marginL + 2.5, this.y - 1.2, 1.1, "F");

        this.setText(COLORS.deepPlum);
        this.doc.setFont("helvetica", "bold");
        this.doc.setFontSize(9.2);
        this.doc.text(leadStr, startX, this.y);

        this.setText(COLORS.darkText);
        this.doc.setFont("helvetica", "normal");
        this.doc.setFontSize(9.2);
        if (firstLine) {
          this.doc.text(firstLine, startX + leadW, this.y);
        }
        if (extraLines.length > 0) {
          this.doc.text(extraLines, startX, this.y + 4.3);
        }
        this.y += totalLines * 4.3 + 2.0;
        continue;
      }

      this.doc.setFont("helvetica", "normal");
      this.doc.setFontSize(9.2);
      const lines = this.doc.splitTextToSize(item.text, maxW);
      const h = lines.length * 4.3 + 2.0;
      this.ensureSpace(h);

      this.setFill(COLORS.magenta);
      this.doc.circle(this.marginL + 2.5, this.y - 1.2, 1.1, "F");

      this.setText(COLORS.darkText);
      this.doc.text(lines, startX, this.y);
      this.y += lines.length * 4.3 + 2.0;
    }
    this.y += 1.5;
  }

  public addCallout(kind: "tip" | "important" | "formula", title: string, body: string) {
    this.doc.setFont("helvetica", "normal");
    this.doc.setFontSize(9);
    const bodyLines = this.doc.splitTextToSize(body, this.contentW - 12);
    const boxH = 8.5 + bodyLines.length * 4.2 + 3.5;
    this.ensureSpace(boxH + 3);

    const bg =
      kind === "important"
        ? COLORS.amberBg
        : kind === "formula"
          ? COLORS.softLavender
          : COLORS.skyBg;
    const accent =
      kind === "important" ? COLORS.gold : kind === "formula" ? COLORS.primaryPurple : COLORS.sky;
    const titleCol =
      kind === "important"
        ? COLORS.amberText
        : kind === "formula"
          ? COLORS.primaryPurple
          : COLORS.skyText;

    this.setFill(bg);
    this.setDraw(accent);
    this.doc.setLineWidth(0.25);
    this.doc.roundedRect(this.marginL, this.y, this.contentW, boxH, 2.2, 2.2, "FD");

    this.setFill(accent);
    this.doc.rect(this.marginL, this.y, 2.8, boxH, "F");

    this.setText(titleCol);
    this.doc.setFont("helvetica", "bold");
    this.doc.setFontSize(9.2);
    this.doc.text(title, this.marginL + 6.5, this.y + 5.8);

    this.setText(COLORS.darkText);
    this.doc.setFont("helvetica", "normal");
    this.doc.setFontSize(8.9);
    this.doc.text(bodyLines, this.marginL + 6.5, this.y + 11.2);

    this.y += boxH + 4;
  }

  public addTable(headers: string[], rows: string[][], colWidths: number[]) {
    const lineH = 4.0;
    const padY = 2.6;

    const renderHeader = () => {
      this.setFill(COLORS.primaryPurple);
      this.doc.roundedRect(this.marginL, this.y, this.contentW, 8, 1.5, 1.5, "F");
      this.setText(COLORS.white);
      this.doc.setFont("helvetica", "bold");
      this.doc.setFontSize(8.3);
      let cx = this.marginL;
      for (let i = 0; i < headers.length; i++) {
        this.doc.text(headers[i]!, cx + 2.5, this.y + 5.3);
        cx += colWidths[i]!;
      }
      this.y += 8;
    };

    this.ensureSpace(20);
    renderHeader();

    for (let rIdx = 0; rIdx < rows.length; rIdx++) {
      const row = rows[rIdx]!;
      this.doc.setFont("helvetica", "normal");
      this.doc.setFontSize(8.3);
      const cellLines = row.map((cell, cIdx) =>
        this.doc.splitTextToSize(cell, colWidths[cIdx]! - 4.5),
      );
      const maxLines = Math.max(...cellLines.map((l) => l.length));
      const rowH = maxLines * lineH + padY * 2;

      if (this.y + rowH > this.bottomY) {
        this.doc.addPage();
        this.y = this.topY;
        renderHeader();
      }

      if (rIdx % 2 === 1) {
        this.setFill(COLORS.softLavender);
        this.doc.rect(this.marginL, this.y, this.contentW, rowH, "F");
      }

      this.setDraw(COLORS.borderLavender);
      this.doc.setLineWidth(0.2);
      this.doc.line(this.marginL, this.y + rowH, this.marginL + this.contentW, this.y + rowH);

      let cx = this.marginL;
      for (let cIdx = 0; cIdx < row.length; cIdx++) {
        this.setText(cIdx === 0 ? COLORS.deepPlum : COLORS.darkText);
        this.doc.setFont("helvetica", cIdx === 0 ? "bold" : "normal");
        this.doc.setFontSize(8.3);
        this.doc.text(cellLines[cIdx]!, cx + 2.5, this.y + padY + 3.2);
        cx += colWidths[cIdx]!;
      }

      this.y += rowH;
    }
    this.y += 4;
  }

  public renderTocOnPage2() {
    this.doc.setPage(2);
    let cy = this.topY;

    this.setFill(COLORS.primaryPurple);
    this.doc.roundedRect(this.marginL, cy, this.contentW, 18, 3, 3, "F");
    this.setFill(COLORS.gold);
    this.doc.rect(this.marginL, cy + 16, this.contentW, 2, "F");

    this.setText(COLORS.white);
    this.doc.setFont("helvetica", "bold");
    this.doc.setFontSize(15);
    this.doc.text("Table of Contents", this.marginL + 7, cy + 8.5);
    this.setText(COLORS.tintPurple);
    this.doc.setFont("helvetica", "normal");
    this.doc.setFontSize(9);
    this.doc.text(
      "Complete chapter index across all Workpulse operations, communication, and administration modules",
      this.marginL + 7,
      cy + 13.8,
    );

    cy += 24;

    for (let i = 0; i < this.tocEntries.length; i++) {
      const entry = this.tocEntries[i]!;
      if (i % 2 === 0) {
        this.setFill(COLORS.softLavender);
        this.doc.roundedRect(this.marginL, cy - 3.5, this.contentW, 11.5, 1.5, 1.5, "F");
      }

      this.setFill(COLORS.tintPurple);
      this.doc.roundedRect(this.marginL + 2, cy - 2, 11, 6, 1.5, 1.5, "F");
      this.setText(COLORS.primaryPurple);
      this.doc.setFont("helvetica", "bold");
      this.doc.setFontSize(8.2);
      this.doc.text(entry.number, this.marginL + 7.5, cy + 2.2, { align: "center" });

      this.setText(COLORS.darkText);
      this.doc.setFont("helvetica", "bold");
      this.doc.setFontSize(9.5);
      this.doc.text(entry.title, this.marginL + 16, cy + 1.5);

      this.setText(COLORS.mutedText);
      this.doc.setFont("helvetica", "normal");
      this.doc.setFontSize(7.8);
      this.doc.text(entry.subtitle, this.marginL + 16, cy + 5.7);

      this.setText(COLORS.primaryPurple);
      this.doc.setFont("helvetica", "bold");
      this.doc.setFontSize(9.5);
      this.doc.text(`p. ${entry.page}`, this.marginL + this.contentW - 3, cy + 2.8, {
        align: "right",
      });

      cy += 12.2;
    }

    cy = Math.max(cy + 4, 245);
    this.setFill(COLORS.deepPlum);
    this.doc.roundedRect(this.marginL, cy, this.contentW, 24, 3, 3, "F");
    this.setText(COLORS.gold);
    this.doc.setFont("helvetica", "bold");
    this.doc.setFontSize(9);
    this.doc.text("WORKPULSE ROLE & PERMISSION LEGEND", this.marginL + 6, cy + 7);
    this.setText(COLORS.white);
    this.doc.setFont("helvetica", "normal");
    this.doc.setFontSize(8.2);
    const legendText = this.doc.splitTextToSize(
      "Super Admin: Full unrestricted View + Edit access across all 15 modules, Role Matrix, Audit Logs, and Owner Command Center.  |  Admin: Team manager with access to assigned reporting members, approvals, and configured module rights.  |  Team Member: Standard contributor access based on Role Matrix or custom per-user overrides.  |  View-Only Mode: Allows inspection while hiding Create/Edit/Approve/Delete actions.",
      this.contentW - 12,
    );
    this.doc.text(legendText, this.marginL + 6, cy + 12.5);
  }

  public stampHeadersAndFooters() {
    const total = this.doc.getNumberOfPages();
    for (let p = 2; p <= total; p++) {
      this.doc.setPage(p);

      this.drawWorkpulseMark(this.marginL + 3.2, 11.2, 6.4, true);
      this.setText(COLORS.primaryPurple);
      this.doc.setFont("helvetica", "bold");
      this.doc.setFontSize(8.8);
      this.doc.text("WORKPULSE", this.marginL + 8.5, 12.3);

      this.setText(COLORS.mutedText);
      this.doc.setFont("helvetica", "normal");
      this.doc.setFontSize(8);
      this.doc.text("Official User & Operations Manual", this.marginL + this.contentW, 12.3, {
        align: "right",
      });

      this.setDraw(COLORS.borderLavender);
      this.doc.setLineWidth(0.3);
      this.doc.line(this.marginL, 16, this.marginL + this.contentW, 16);

      this.doc.line(this.marginL, 283, this.marginL + this.contentW, 283);
      this.setText(COLORS.lightMuted);
      this.doc.setFont("helvetica", "normal");
      this.doc.setFontSize(7.8);
      this.doc.text("Workpulse Internal Portal Guide  -  Confidential", this.marginL, 288);

      this.setText(COLORS.primaryPurple);
      this.doc.setFont("helvetica", "bold");
      this.doc.text(`Page ${p} of ${total}`, this.marginL + this.contentW, 288, {
        align: "right",
      });
    }
  }
}

export function buildWorkpulseManualDocument(): jsPDF {
  const m = new WorkpulseManualBuilder();

  m.addCoverPage();
  m.addBlankTocPage();
  m.doc.addPage();
  m.y = m.topY;

  for (let idx = 0; idx < WORKPULSE_MANUAL_CHAPTERS.length; idx++) {
    const chapter = WORKPULSE_MANUAL_CHAPTERS[idx]!;
    m.startModuleSection(
      chapter.number,
      chapter.title,
      chapter.subtitle,
      chapter.access,
      chapter.navigation,
      idx > 0,
    );

    if (chapter.summary) {
      m.addParagraph(chapter.summary);
    }

    for (const sub of chapter.subsections) {
      m.addSubheading(sub.heading);
      if (sub.paragraph) {
        m.addParagraph(sub.paragraph);
      }
      if (sub.steps) {
        m.addSteps(sub.steps);
      }
      if (sub.bullets) {
        m.addBullets(sub.bullets);
      }
      if (sub.table) {
        m.addTable(sub.table.headers, sub.table.rows, sub.table.colWidths);
      }
      if (sub.callout) {
        m.addCallout(sub.callout.kind, sub.callout.title, sub.callout.body);
      }
    }
  }

  m.renderTocOnPage2();
  m.stampHeadersAndFooters();
  return m.doc;
}

export function isValidPdfBytes(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength > 100 &&
    bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46 && // F
    bytes[4] === 0x2d // -
  );
}

export function buildWorkpulseManualBytes(): Uint8Array {
  const doc = buildWorkpulseManualDocument();
  const ab = doc.output("arraybuffer");
  return new Uint8Array(ab);
}

export async function downloadWorkpulseManualPdf(): Promise<{ source: "server" | "client" }> {
  let pdfBytes: Uint8Array | null = null;
  let source: "server" | "client" = "client";

  try {
    const res = await fetch("/api/manual/pdf?download=1", {
      method: "GET",
      credentials: "include",
      cache: "no-store",
    });
    const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
    if (res.ok && contentType.includes("application/pdf")) {
      const candidate = new Uint8Array(await res.arrayBuffer());
      if (isValidPdfBytes(candidate)) {
        pdfBytes = candidate;
        source = "server";
      }
    }
  } catch {
    // Fall back to direct local generation below
  }

  if (!pdfBytes) {
    pdfBytes = buildWorkpulseManualBytes();
    source = "client";
  }

  const normalizedBytes = new Uint8Array(pdfBytes);
  const blob = new Blob([normalizedBytes.buffer], { type: "application/pdf" });
  const blobUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = blobUrl;
  link.download = "Workpulse-User-Manual.pdf";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(blobUrl), 4000);

  return { source };
}
