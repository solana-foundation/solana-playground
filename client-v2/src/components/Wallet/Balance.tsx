import { useBalance } from "../../hooks";

const Balance = () => {
  const balance = useBalance();
  if (balance === null) return null;

  return (
    <div className="mt-2 mb-6 flex justify-center type-heading-xl text-subtle">
      {balance === 0 ? 0 : balance.toFixed(3)} SOL
    </div>
  );
};

export default Balance;
