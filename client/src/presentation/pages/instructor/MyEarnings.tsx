import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, TextField, Typography } from "@mui/material";
import { toast } from "react-toastify";
import { courseService } from "../../../infrastructure/api/courseService";

/** Amounts are whole paise (1/100 rupee), exactly as the server calculated them. */
interface EarningsSummary {
  sharePercent: number;
  grossSalesPaise: number;
  grossEarningsPaise: number;
  refundsPaise: number;
  /** Share lost to chargebacks decided against the instructor. */
  disputesLostPaise: number;
  netEarningsPaise: number;
  simulatedPayoutsPaise: number;
  /** Share held while a chargeback is open: not lost yet, but not withdrawable. */
  disputedReservedPaise: number;
  /** Earnings less refunds, lost disputes and payouts. */
  settledBalancePaise: number;
  availableBalancePaise: number;
  actualPayoutsSupported: boolean;
}

interface HistoryEntry {
  type: "sale" | "refund" | "simulated_payout" | "dispute";
  date: string;
  courseTitle?: string;
  orderPaise?: number;
  amountPaise: number;
}

interface History {
  page: number;
  pages: number;
  entries: HistoryEntry[];
}

const rupees = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" });
const money = (paise: number) => rupees.format(paise / 100);

const TYPE_LABELS: Record<HistoryEntry["type"], string> = {
  sale: "Sale",
  refund: "Refund",
  simulated_payout: "Simulated payout",
  dispute: "Chargeback lost",
};

const Earnings = () => {
  const [summary, setSummary] = useState<EarningsSummary | null>(null);
  const [history, setHistory] = useState<History | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState("");
  const [saving, setSaving] = useState(false);
  // Stays the same when a request is repeated, so that the server records the payout only once.
  const requestId = useRef("");

  const load = useCallback(async (page: number) => {
    try {
      const [summaryResponse, historyResponse] = await Promise.all([
        courseService.getEarningsDetails(),
        courseService.getEarningsHistory(page),
      ]);
      setSummary(summaryResponse.data);
      setHistory(historyResponse.data);
      setFailed(false);
    } catch (error) {
      console.error("Error fetching earnings:", error);
      setFailed(true);
    }
  }, []);

  useEffect(() => { load(1); }, [load]);

  const changeAmount = (value: string) => {
    setAmount(value);
    requestId.current = crypto.randomUUID();
  };

  const openDialog = () => {
    changeAmount("");
    setOpen(true);
  };

  const submitPayout = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    try {
      await courseService.simulatePayout({ amount: amount.trim(), requestId: requestId.current });
      toast.success("Simulated payout recorded. No money was sent.");
      setOpen(false);
      await load(1);
    } catch (error: any) {
      toast.error(error.response?.data?.message ?? "The simulated payout could not be recorded. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  if (failed) {
    return (
      <div className="p-2">
        <Alert severity="error" action={<Button color="inherit" size="small" onClick={() => load(1)}>Try again</Button>}>
          Your earnings could not be loaded.
        </Alert>
      </div>
    );
  }
  if (!summary || !history) return <Typography className="p-2">Loading your earnings…</Typography>;

  const figures = [
    { label: "Gross earnings", paise: summary.grossEarningsPaise, note: `${summary.sharePercent}% of ${money(summary.grossSalesPaise)} in sales` },
    { label: "Refunds and deductions", paise: 0 - summary.refundsPaise, note: "Your share of money returned to students" },
    { label: "Chargebacks lost", paise: 0 - summary.disputesLostPaise, note: "Your share of payments lost to a chargeback" },
    { label: "Net earnings", paise: summary.netEarningsPaise, note: "Gross earnings less refunds and lost chargebacks" },
    { label: "Simulated payouts", paise: 0 - summary.simulatedPayoutsPaise, note: "Recorded in TutorG only, not sent to a bank" },
    { label: "Held for open disputes", paise: 0 - summary.disputedReservedPaise, note: "Reserved while a chargeback is decided — not available to withdraw" },
    { label: "Available balance", paise: summary.availableBalancePaise, note: "What you can withdraw: settled earnings, less money held for open disputes" },
    ...(summary.actualPayoutsSupported ? [] : [{ label: "Actual payouts", paise: null, note: "Not supported: TutorG cannot transfer money" }]),
  ];

  return (
    <div className="p-2">
      <Typography variant="h5" component="h1" gutterBottom>My Earnings</Typography>

      <Alert severity="info" className="mb-6">
        Payouts in TutorG are simulated. They change the balance shown here, but no money is sent to your bank account.
      </Alert>

      <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 mb-6">
        {figures.map(({ label, paise, note }) => (
          <div key={label} className="bg-white border rounded-lg shadow-sm p-4">
            <dt className="text-sm font-semibold text-gray-600">{label}</dt>
            <dd className={`text-2xl font-bold my-1 ${paise !== null && paise < 0 ? "text-red-700" : "text-gray-900"}`}>
              {paise === null ? "Not available" : money(paise)}
            </dd>
            <dd className="text-sm text-gray-600">{note}</dd>
          </div>
        ))}
      </dl>

      {summary.availableBalancePaise < 0 && (
        <Alert severity="warning" className="mb-6">
          Your balance is negative, because a sale was refunded or charged back after a simulated payout. New sales are set against it.
        </Alert>
      )}

      <Button variant="contained" onClick={openDialog} disabled={summary.availableBalancePaise <= 0}>
        Simulate a payout
      </Button>

      <Dialog open={open} onClose={() => !saving && setOpen(false)} aria-labelledby="payout-title">
        <form onSubmit={submitPayout}>
          <DialogTitle id="payout-title">Simulate a payout</DialogTitle>
          <DialogContent>
            <Typography gutterBottom>Available balance: {money(summary.availableBalancePaise)}</Typography>
            <TextField
              label="Amount in ₹"
              value={amount}
              onChange={(event) => changeAmount(event.target.value)}
              inputProps={{ inputMode: "decimal" }}
              margin="normal"
              fullWidth
              required
              autoFocus
            />
            <Typography variant="body2">This is a simulation. No money will be sent.</Typography>
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setOpen(false)} disabled={saving}>Cancel</Button>
            <Button type="submit" variant="contained" disabled={saving}>{saving ? "Recording…" : "Record simulated payout"}</Button>
          </DialogActions>
        </form>
      </Dialog>

      <Typography variant="h6" component="h2" className="pt-8" gutterBottom>History</Typography>
      {history.entries.length === 0 ? (
        <Typography>No sales yet. Your sales, refunds and simulated payouts will be listed here.</Typography>
      ) : (
        <div className="overflow-x-auto">
          <table className="min-w-full bg-white text-left">
            <thead>
              <tr className="border-b">
                <th scope="col" className="px-4 py-2">Date</th>
                <th scope="col" className="px-4 py-2">Type</th>
                <th scope="col" className="px-4 py-2">Course</th>
                <th scope="col" className="px-4 py-2 text-right whitespace-nowrap">Student paid</th>
                <th scope="col" className="px-4 py-2 text-right whitespace-nowrap">Your balance</th>
              </tr>
            </thead>
            <tbody>
              {history.entries.map((entry, index) => (
                <tr key={index} className="border-b">
                  <td className="px-4 py-2 whitespace-nowrap">{new Date(entry.date).toLocaleDateString("en-GB")}</td>
                  <td className="px-4 py-2 whitespace-nowrap">{TYPE_LABELS[entry.type]}</td>
                  <td className="px-4 py-2">{entry.courseTitle ?? "–"}</td>
                  <td className="px-4 py-2 text-right whitespace-nowrap">{entry.orderPaise === undefined ? "–" : money(entry.orderPaise)}</td>
                  <td className="px-4 py-2 text-right whitespace-nowrap font-semibold">{entry.amountPaise > 0 && "+"}{money(entry.amountPaise)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {history.pages > 1 && (
        <div className="flex justify-center items-center gap-2 mt-4">
          <Button disabled={history.page <= 1} onClick={() => load(history.page - 1)}>Previous</Button>
          <span>Page {history.page} of {history.pages}</span>
          <Button disabled={history.page >= history.pages} onClick={() => load(history.page + 1)}>Next</Button>
        </div>
      )}
    </div>
  );
};

export default Earnings;
