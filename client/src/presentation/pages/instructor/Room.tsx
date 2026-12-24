import React, { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { ZegoUIKitPrebuilt } from '@zegocloud/zego-uikit-prebuilt';
import api, { errorMessage } from '../../../infrastructure/api/api';

const BACK_TO: Record<string, string> = {
  instructor: '/instructor/messages',
  user: '/user-profile',
  admin: '/admin',
};

/** The video call of one student and one instructor. The server decides who may join and signs the token. */
function Room() {
  const { roomId = '' } = useParams<{ roomId: string }>();
  const navigate = useNavigate();
  const container = useRef<HTMLDivElement>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let left = false;
    let call: ReturnType<typeof ZegoUIKitPrebuilt.create> | undefined;

    api.get('/user/video-call/token', { params: { roomId } })
      .then(({ data: { token, appId, userId, username } }) => {
        if (left) return;
        call = ZegoUIKitPrebuilt.create(
          ZegoUIKitPrebuilt.generateKitTokenForProduction(appId, token, roomId, userId, username));
        call.joinRoom({
          container: container.current,
          sharedLinks: [{ name: 'Copy Link', url: `${window.location.origin}/chat/${roomId}` }],
          scenario: { mode: ZegoUIKitPrebuilt.VideoConference },
          showScreenSharingButton: true,
          onLeaveRoom: () => navigate(BACK_TO[localStorage.getItem('role') ?? ''] ?? '/'),
        });
      })
      .catch((err) => { if (!left) setError(errorMessage(err, 'The call could not be started. Please try again.')); });

    return () => {
      left = true;
      call?.destroy();
    };
  }, [roomId, navigate]);

  return (
    <div className="flex justify-center items-center h-screen bg-gradient-to-br from-pink-300 via-purple-300 to-indigo-400">
      <div className="bg-white rounded-lg shadow-lg text-center w-full">
        <h2 className="text-2xl font-bold text-gray-800 mb-4">Welcome to the TutorG Meeting Room</h2>
        <p className="text-gray-600 mb-6">Engage, Share, and Collaborate Seamlessly!</p>
        {error && <p className="text-red-600 font-semibold pb-6" role="alert">{error}</p>}
        <div ref={container} className="border-2 border-dashed border-gray-300 rounded-lg bg-gray-100 "></div>
      </div>
    </div>
  );
}

export default Room;
