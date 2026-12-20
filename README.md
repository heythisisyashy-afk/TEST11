# RestroOS - Complete Restaurant Management Ecosystem

A production-ready, multi-tenant restaurant management SaaS platform with QR ordering, POS, Kitchen Display System (KDS), inventory management, CRM, and more.

> **Built for a single developer** - modular architecture, incremental development, no rush timeline.

## 📋 Overview

RestroOS helps restaurants manage their entire business from a single platform:

| Module | Description |
|--------|-------------|
| 1 | Customer QR Ordering System |
| 2 | Restaurant POS & Billing |
| 3 | Self-Ordering Kiosk |
| 4 | Captain/Waiter Application |
| 5 | Kitchen Display System (KDS) |
| 6 | Restaurant Admin Dashboard |
| 7 | Inventory & Stock Management |
| 8 | Customer CRM & Loyalty |
| 9 | Reservation & Waitlist |
| 10 | Delivery Management |
| 11 | WhatsApp & Notification System |
| 12 | Multi-Branch Management |
| 13 | AI-Powered Features |
| 14 | Super Admin Panel |
| 15 | GPS Geo-fencing & Anti-Fake Order Shield |
| 16 | Live Browser-Based KDS |
| 17 | QR Menu + AI Upselling |
| 18 | Smart Notification Engine |
| 19 | Advanced Security & Reliability |

## 🛠 Technology Stack

- **Frontend**: Next.js 14 (App Router), React 18, TypeScript, Tailwind CSS
- **Backend**: Next.js API Routes, Node.js
- **Database**: PostgreSQL with Prisma ORM
- **Authentication**: Custom JWT + bcrypt (role-based access control)
- **Real-time**: Socket.io (for KDS, POS updates)
- **Payments**: Stripe, Razorpay (configurable)
- **Notifications**: WhatsApp Business API, Email, SMS
- **PWA**: Service workers, Web App Manifest
- **Deployment**: Vercel, Docker-ready

## 📁 Project Structure

```
restro-os/
├── prisma/
│   ├── schema.prisma          # Database schema (40+ models)
│   └── migrations/            # Database migrations
├── src/
│   ├── app/
│   │   ├── (public)/          # Public pages (QR menu, login, register)
│   │   ├── (dashboard)/       # Restaurant dashboard (POS, KDS, etc.)
│   │   ├── api/               # API routes
│   │   │   ├── auth/          # Authentication endpoints
│   │   │   ├── qr/            # QR ordering endpoints
│   │   │   ├── kds/           # Kitchen display endpoints
│   │   │   └── pos/           # POS endpoints
│   │   ├── layout.tsx         # Root layout
│   │   └── page.tsx           # Landing page
│   ├── components/
│   │   ├── shared/            # Shared UI components (button, card, input)
│   │   ├── shared/layout/     # Layout components (sidebar, header)
│   │   ├── kds/               # KDS components
│   │   ├── pos/               # POS components
│   │   └── qr-menu/           # QR menu components
│   ├── lib/
│   │   ├── prisma.ts          # Prisma client singleton
│   │   ├── auth.ts            # Authentication utilities
│   │   └── utils.ts           # Helper functions (geo-fencing, currency, etc.)
│   └── middleware.ts          # Next.js middleware (auth, tenant isolation)
├── public/
│   ├── manifest.json          # PWA manifest
│   └── sw.js                  # Service worker
├── package.json
├── tailwind.config.ts
├── tsconfig.json
└── .env.example               # Environment variables template
```

## 🚀 Getting Started

### Prerequisites

- Node.js 18+ 
- PostgreSQL database
- npm or yarn

### Installation

```bash
# Clone the project
cd restro-os

# Install dependencies
npm install

# Set up environment variables
cp .env.example .env
# Edit .env with your database URL and other settings

# Generate Prisma client
npm run db:generate

# Push schema to database (development)
npm run db:push

# Or run migrations (production)
npm run db:migrate

# Start development server
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) to see the application.

### Initial Setup

1. Navigate to `/register` to create your first restaurant account
2. Navigate to `/login` to sign in
3. Access `/dashboard` to manage your restaurant
4. Access `/qr/[slug]` to view the customer QR menu
5. Access `/pos` for the point-of-sale interface
6. Access `/kds` for the kitchen display system

## 🗄 Database Schema

The database includes 40+ models covering:

- **Users & Authentication**: Users, Roles, Sessions, OTP, Refresh Tokens
- **Multi-tenant**: Restaurants, Branches, User-Restaurant links
- **Table Management**: Tables, QR Codes, Table Status
- **Menu System**: Categories, Items, Variants, Addons
- **Orders**: Orders, Order Items, Order Status History
- **Payments**: Payments, Invoices, Tax Configurations
- **Discounts**: Coupons, Coupon Usage
- **Customers & Loyalty**: Customers, Loyalty Points, Store Credits
- **Staff**: Employees, Attendance
- **Inventory**: Ingredients, Recipes, Suppliers, Purchase Orders, Stock Movements
- **KDS**: Kitchen Stations, Kitchen Analytics
- **Reservations**: Reservations, Waitlist
- **Notifications**: Notifications, WhatsApp Templates
- **AI**: Recommendations, Recommendation Analytics
- **Security**: Audit Logs, Geo-fence Audit, Waiter Requests

See `prisma/schema.prisma` for the complete schema.

## 🔌 API Endpoints

### Authentication
- `POST /api/auth/login` - User login
- `POST /api/auth/register` - User registration (creates restaurant)
- `POST /api/auth/logout` - User logout

### QR Ordering
- `GET /api/qr/[slug]` - Get restaurant menu data for QR scanning
- `POST /api/qr/orders` - Create order from QR menu

### Kitchen Display System (KDS)
- `GET /api/kds/orders` - Get active kitchen orders
- `PATCH /api/kds/orders/[orderId]/status` - Update order status

### POS
- `POST /api/pos/orders` - Create POS order

## 📱 PWA Features

RestroOS is a Progressive Web App:

- Installable on mobile devices
- Works offline (cached static assets)
- Background sync for offline orders
- Push notifications for order updates
- Add to Home Screen support

To test PWA features, build for production:
```bash
npm run build
npm run start
```

## 🗺 Development Roadmap (Phased)

### Phase 1: Foundation (Current)
- [x] Project structure & configuration
- [x] Database schema (all 40+ models)
- [x] Authentication & RBAC
- [x] Multi-tenant restaurant setup
- [x] QR ordering system (basic)
- [x] POS interface (basic)
- [x] Kitchen Display System (basic)
- [x] Dashboard with KPIs

### Phase 2: Core Operations
- [ ] Waiter/Captain mobile app
- [ ] Self-service kiosk interface
- [ ] Table management
- [ ] Reservations & waitlist
- [ ] Real-time WebSocket updates

### Phase 3: Intelligence & Operations
- [ ] Inventory management with recipe tracking
- [ ] Customer CRM & loyalty program
- [ ] Advanced reporting & analytics
- [ ] Export reports (Excel, CSV, PDF)

### Phase 4: Scale & AI
- [ ] Multi-branch management
- [ ] AI recommendations & upselling
- [ ] GPS geo-fencing
- [ ] WhatsApp notifications
- [ ] Super admin panel
- [ ] Subscription plans

## 🔐 Security Features

- Role-based access control (Owner, Manager, Cashier, Waiter, Kitchen, Customer)
- Tenant isolation (restaurants cannot access each other's data)
- Password hashing with bcrypt
- JWT-based sessions
- Audit logging for all actions
- Input validation with Zod
- Idempotency keys for payments
- No raw card details stored
- Server-side validation of all financial calculations

## 📖 Module Documentation

Each module has detailed documentation:

- `docs/authentication.md` - Auth & RBAC
- `docs/qr-ordering.md` - QR ordering system
- `docs/pos-billing.md` - POS & billing
- `docs/kds.md` - Kitchen Display System
- `docs/inventory.md` - Inventory management
- `docs/crm-loyalty.md` - Customer CRM & loyalty
- `docs/geo-fencing.md` - GPS geo-fencing
- `docs/whatsapp.md` - WhatsApp integration
- `docs/ai-features.md` - AI recommendations
- `docs/deployment.md` - Deployment guide

*(Documentation files will be created as each phase is implemented)*

## 🧪 Testing

```bash
# Run tests
npm test

# Run tests in watch mode
npm run test:watch
```

## 🚢 Deployment

### Vercel (Recommended)

1. Push code to GitHub
2. Connect repository to Vercel
3. Add environment variables
4. Deploy

### Docker

```bash
docker build -t restro-os .
docker run -p 3000:3000 --env-file .env restro-os
```

### Manual

```bash
npm run build
npm start
```

## 🤝 Contributing

This is a personal project being built incrementally. Feel free to fork and adapt for your needs.

## 📄 License

MIT License - see LICENSE file for details.

## 🆘 Support

For questions about the architecture or implementation, check the documentation in `docs/` or open an issue.

---

**RestroOS** - Built for restaurants, designed for growth.