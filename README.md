# Budget Allocations

**[Overview](./README.md)** | **[Changelog](./CHANGELOG.md)** | **[Documentation](./docs/README.md)** | **[User guides](./docs/README.md#user-guides)** | **[Plans](./docs/README.md#implementation-plans)**

A calm, practical budgeting app for planning monthly spending, assigning money to accounts, and keeping a clear view of your wider financial position.

**[Try Budget Allocations free →](https://budget-allocations.vercel.app/)**

## What you can do

- Build a monthly plan from income, essential expenses, and savings goals.
- Explore saved what-if budgets for moves, contracts, rental income, side hustles, or changes in spending.
- Compare a dated budget snapshot with projected income, spending, savings, and upfront costs.
- Work out total income needed or the contribution required from one income source.
- Assign budget items to current or savings accounts and view the resulting transfer plan.
- Track account balances, property, investments, pensions, and other assets.
- Record debts and see net worth calculated from your latest manual figures.
- Choose the currency used throughout the app.
- Start with a private seven-day guest workspace or create an account with email and password.
- Submit feedback from inside the app.

## Tech stack

- React and TypeScript
- Vite
- Convex for the database, backend functions, and authentication
- Convex Auth for password and anonymous sign-in

## Local development

### Prerequisites

- Node.js 18 or newer
- A Convex account and development deployment

### Setup

1. Install dependencies:

   ```bash
   npm install
   ```

2. Copy the environment template and add your deployment values:

   ```bash
   cp .env.example .env.local
   ```

   Keep `.env.local` private. It is excluded from version control.

3. Start the frontend and Convex development servers:

   ```bash
   npm run dev
   ```

   Or use the equivalent one-command shortcut:

   ```bash
   npm start
   ```

The Vite frontend runs alongside `convex dev`, which watches and updates backend functions as they change.

## Environment variables

`.env.example` lists the optional server-side values used by the app:

- `ADMIN_EMAILS` — comma-separated email addresses with access to the admin area.
- `RESEND_API_KEY` and `AUTH_EMAIL_FROM` configure the shared Resend sender for password resets, fund invitations, and fund verification codes.
- `APP_URL` sets the app address in password reset and invitation emails. On the live backend, set it to the public app origin.
- `FUND_EMAIL_TEST_RECIPIENTS` restricts fund email to the listed addresses when set. Keep it configured on development and preview deployments. Leave it unset for unrestricted delivery on the backend that serves the live app.

Convex also needs the deployment variables used by the Vite client, including `VITE_CONVEX_URL` and `CONVEX_DEPLOYMENT`. These are normally supplied by the Convex CLI for the selected development deployment.

## Useful commands

```bash
npm run dev    # Start Vite and Convex in watch mode
npm test       # Run calculations, autosave, UI, and backend tests
npm run typecheck # Check frontend and backend TypeScript
npm run build  # Create a production frontend build
npm run lint   # Type-check, validate Convex, and build
```

For production deployment, follow the [Convex production documentation](https://docs.convex.dev/production/) and the [Vercel deployment documentation](https://vercel.com/docs/deployments).

## Project structure

```text
src/       React frontend and UI components
convex/    Database schema, queries, mutations, and authentication
public/    Static assets
```

## Documentation

- [Documentation index](./docs/README.md)
