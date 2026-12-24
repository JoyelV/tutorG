import React from 'react';

export const inputClasses =
  'w-full px-4 py-3 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500';
export const buttonClasses =
  'w-full px-4 py-3 font-semibold text-white bg-blue-500 rounded-lg hover:bg-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-50';

/** The frame of the pages for people who cannot log in. */
const AccountCard: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <div className="flex justify-center items-center min-h-screen bg-gray-100">
    <div className="bg-white p-8 rounded-lg shadow-lg w-full max-w-md">
      <h2 className="text-2xl font-semibold text-center text-gray-800 mb-6">{title}</h2>
      {children}
    </div>
  </div>
);

export default AccountCard;
