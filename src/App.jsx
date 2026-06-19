import React, { useState, useRef, useEffect } from "react";
import { PDFDocument } from "pdf-lib";
import { db, auth } from "./firebase"; 
import { collection, addDoc, query, where, onSnapshot, orderBy } from "firebase/firestore";
import { onAuthStateChanged, signOut } from "firebase/auth";
import Login from "./Login";

function App() {
  const [user, setUser] = useState(null);
  const [authLoading, setAuthLoading] = useState(true);

  const [pdfFile, setPdfFile] = useState(null);
  const [pdfBlob, setPdfBlob] = useState(null);
  const [isUploading, setIsUploading] = useState(false);
  const [isCanvasEmpty, setIsCanvasEmpty] = useState(true);

  // --- Drag & Drop Bounding Box States ---
  const [sigPosition, setSigPosition] = useState({ x: 50, y: 50 });
  const [isDragging, setIsDragging] = useState(false);
  const dragStart = useRef({ x: 0, y: 0 });
  const viewerContainerRef = useRef(null);

  const canvasRef = useRef(null);
  const [drawing, setDrawing] = useState(false);
  const [history, setHistory] = useState([]);

  // Listen to Firebase Auth
  useEffect(() => {
    const unsubscribeAuth = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setAuthLoading(false);
    });
    return () => unsubscribeAuth();
  }, []);

  // Live Sync Firestore Records for the logged-in user
  useEffect(() => {
    if (!user) return;

    const q = query(
      collection(db, "signatures"),
      where("userId", "==", user.uid),
      orderBy("signedAt", "desc")
    );

    const unsubscribeSnapshot = onSnapshot(q, (snapshot) => {
      const records = snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data()
      }));
      setHistory(records);
    });

    return () => unsubscribeSnapshot();
  }, [user]);

  // --- Bulletproof Global Window Mouse Tracker for Dragging ---
  useEffect(() => {
    const handleMouseMove = (e) => {
      if (!isDragging || !viewerContainerRef.current) return;
      
      const container = viewerContainerRef.current.getBoundingClientRect();
      
      // Calculate where the box wants to go based on mouse distance change
      let newX = e.clientX - dragStart.current.x;
      let newY = e.clientY - dragStart.current.y;

      // Boundary Guardrails: Keep signature inside the bounds of the PDF container
      if (newX < 0) newX = 0;
      if (newY < 0) newY = 0;
      if (newX > container.width - 150) newX = container.width - 150; // Box Width constraint
      if (newY > container.height - 60) newY = container.height - 60; // Box Height constraint

      setSigPosition({ x: newX, y: newY });
    };

    const handleMouseUp = () => {
      setIsDragging(false);
    };

    // Attach global window event listeners only when actively dragging
    if (isDragging) {
      window.addEventListener("mousemove", handleMouseMove);
      window.addEventListener("mouseup", handleMouseUp);
    }

    // Clean up event listeners to preserve memory performance
    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
    };
  }, [isDragging]);

  const handleLogout = () => {
    signOut(auth);
    setPdfFile(null);
    setPdfBlob(null);
  };

  const handleFileChange = (e) => {
    const file = e.target.files[0];
    if (file && file.type === "application/pdf") {
      setPdfBlob(file);
      setPdfFile(URL.createObjectURL(file));
    } else {
      alert("Please select a PDF file.");
    }
  };

  // --- Signature Canvas Utilities ---
  const startDrawing = (e) => {
    const canvas = canvasRef.current;
    const ctx = canvas.getContext("2d");
    ctx.beginPath();
    ctx.moveTo(e.nativeEvent.offsetX, e.nativeEvent.offsetY);
    setDrawing(true);
    setIsCanvasEmpty(false);
  };

  const draw = (e) => {
    if (!drawing) return;
    const canvas = canvasRef.current;
    const ctx = canvas.getContext("2d");
    ctx.lineWidth = 2;
    ctx.lineCap = "round";
    ctx.lineTo(e.nativeEvent.offsetX, e.nativeEvent.offsetY);
    ctx.stroke();
  };

  const stopDrawing = () => setDrawing(false);

  const clearSignature = () => {
    const canvas = canvasRef.current;
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    setIsCanvasEmpty(true);
  };

  // Triggered when clicking down directly onto the floating blue proxy box
  const handleDragStart = (e) => {
    e.preventDefault(); // Prevents browser text highlight bugs while dragging
    setIsDragging(true);
    dragStart.current = {
      x: e.clientX - sigPosition.x,
      y: e.clientY - sigPosition.y
    };
  };

  // --- Smart Document Translation Compiler ---
  const downloadSignedPDF = async () => {
    try {
      if (!pdfBlob || isCanvasEmpty) return alert("Upload PDF and sign first.");
      if (!viewerContainerRef.current) return;

      const canvas = canvasRef.current;
      const signatureDataUrl = canvas.toDataURL("image/png");
      const existingPdfBytes = await pdfBlob.arrayBuffer();
      const pdfDoc = await PDFDocument.load(existingPdfBytes);
      const signatureImage = await pdfDoc.embedPng(signatureDataUrl);
      const pages = pdfDoc.getPages();

      if (pages.length === 0) return alert("PDF contains no pages.");
      const firstPage = pages[0];

      // Read real internal PDF document dimensions
      const { width: pdfWidth, height: pdfHeight } = firstPage.getSize();
      const containerRect = viewerContainerRef.current.getBoundingClientRect();

      // Ratio Calculations: Maps UI rendering scale to absolute PDF scale points
      const scaleX = pdfWidth / containerRect.width;
      const scaleY = pdfHeight / containerRect.height;

      // Mathematical Translation: Inverts screen Top-Left Y coordinates to PDF Bottom-Left Y points
      const finalX = sigPosition.x * scaleX;
      const finalY = (containerRect.height - sigPosition.y - 60) * scaleY; 

      firstPage.drawImage(signatureImage, {
        x: finalX,
        y: finalY,
        width: 150 * scaleX,
        height: 60 * scaleY,
      });

      const pdfBytes = await pdfDoc.save();
      const blob = new Blob([pdfBytes], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);

      const link = document.createElement("a");
      link.href = url;
      link.download = `signed_${pdfBlob.name || "document.pdf"}`;
      document.body.appendChild(link);
      link.click();
      
      setTimeout(() => {
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
      }, 100);
    } catch (error) {
      alert("Compiler Error: " + error.message);
    }
  };

  const saveSignatureToFirestore = async () => {
    try {
      if (isCanvasEmpty) return alert("Please draw a signature first.");
      setIsUploading(true);
      const canvas = canvasRef.current;
      const signatureDataUrl = canvas.toDataURL("image/png");

      await addDoc(collection(db, "signatures"), {
        userId: user.uid,
        userEmail: user.email,
        documentName: pdfBlob ? pdfBlob.name : "Unnamed Document",
        signatureImage: signatureDataUrl, 
        coordinates: { x: sigPosition.x, y: sigPosition.y },
        signedAt: new Date().toISOString(),
      });

      alert("🎉 Audit trail record logged to Firestore!");
    } catch (error) {
      alert("🔴 FIRESTORE ERROR: " + error.message);
    } finally {
      setIsUploading(false);
    }
  };

  if (authLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50">
        <div className="text-slate-500 font-semibold text-sm animate-pulse">Loading system settings...</div>
      </div>
    );
  }

  if (!user) return <Login />;

  return (
    <div className="min-h-screen bg-slate-100 font-sans pb-12">
      {/* Navbar */}
      <nav className="bg-white border-b border-slate-200 px-6 py-4 flex justify-between items-center shadow-sm">
        <div className="flex items-center gap-2">
          <span className="text-xl">📄</span>
          <h1 className="text-lg font-bold text-slate-800 tracking-tight">E-Sign Flow Dashboard</h1>
        </div>
        <div className="flex items-center gap-4">
          <span className="text-sm font-medium text-slate-600 bg-slate-100 px-3 py-1.5 rounded-full">👤 {user.email}</span>
          <button onClick={handleLogout} className="text-sm font-bold text-red-600 hover:text-red-700 transition-colors">Sign Out</button>
        </div>
      </nav>

      <div className="max-w-5xl mx-auto mt-8 px-4 space-y-8">
        {/* Step 1: Upload */}
        <div className="bg-white p-6 rounded-xl shadow-md border border-slate-200 text-center">
          <h2 className="text-base font-bold text-slate-700 mb-4 uppercase tracking-wider">Step 1: Upload Your Document</h2>
          <input
            type="file"
            accept="application/pdf"
            onChange={handleFileChange}
            className="text-sm file:mr-4 file:py-2 file:px-4 file:rounded-full file:border-0 file:text-sm file:font-semibold file:bg-blue-50 file:text-blue-700 hover:file:bg-blue-100 cursor-pointer"
          />
        </div>

        {/* Dynamic Studio Panels */}
        {pdfFile && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-8 items-start">
            <div className="lg:col-span-2 relative bg-white p-2 rounded-xl shadow-md border border-slate-200 flex justify-center">
              <div 
                ref={viewerContainerRef} 
                className="relative w-full h-[600px] overflow-hidden rounded-lg bg-slate-400 select-none"
              >
                {/* PDF Object Core Layout */}
                <object data={pdfFile} type="application/pdf" className="w-full h-full pointer-events-none">
                  <p className="p-4 text-sm text-slate-500">Inline preview unavailable.</p>
                </object>

                {/* The Floating Draggable Signature Overlay Target */}
                {!isCanvasEmpty && (
                  <div
                    onMouseDown={handleDragStart}
                    style={{ left: `${sigPosition.x}px`, top: `${sigPosition.y}px` }}
                    className={`absolute w-[150px] min-h-[60px] max-h-[60px] border-2 bg-blue-500/20 flex items-center justify-center cursor-move text-xs font-bold transition-shadow rounded touch-none select-none ${
                      isDragging ? "border-blue-600 shadow-xl bg-blue-500/40 scale-102" : "border-blue-500 shadow-md"
                    }`}
                  >
                    <div className="bg-blue-600 text-white px-2 py-0.5 rounded text-[10px] pointer-events-none absolute -top-5 left-0 shadow">
                      {isDragging ? "Moving..." : "Drag Position"}
                    </div>
                    <span className="text-blue-900 text-center pointer-events-none text-[11px] font-extrabold uppercase tracking-wide">
                      ✍️ Signature
                    </span>
                  </div>
                )}
              </div>
            </div>

            {/* Canvas Control Panel */}
            <div className="bg-white p-6 rounded-xl shadow-md border border-slate-200 text-center space-y-6">
              <div>
                <h3 className="text-base font-bold text-slate-700 mb-3 uppercase tracking-wider">Step 2: Draw Signature</h3>
                <div className="border border-slate-200 rounded-lg overflow-hidden bg-slate-50 shadow-inner inline-block">
                  <canvas
                    ref={canvasRef}
                    width={400}
                    height={150}
                    className="cursor-crosshair block bg-white"
                    onMouseDown={startDrawing}
                    onMouseMove={draw}
                    onMouseUp={stopDrawing}
                    onMouseLeave={stopDrawing}
                  />
                </div>
              </div>

              <div className="flex flex-col gap-2">
                <button onClick={clearSignature} className="w-full py-2.5 text-sm font-semibold text-slate-600 border border-slate-300 rounded-lg bg-white hover:bg-slate-50 transition-colors">Clear Canvas</button>
                <button onClick={downloadSignedPDF} className="w-full py-2.5 text-sm font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors shadow-md shadow-blue-100">Download Signed PDF</button>
                <button onClick={saveSignatureToFirestore} disabled={isUploading} className="w-full py-2.5 text-sm font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg transition-colors shadow-md shadow-emerald-100 disabled:bg-slate-300 disabled:cursor-not-allowed">
                  {isUploading ? "Logging..." : "Log to Cloud Audit"}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Audit Trail Dashboard Logs Layout */}
        <div className="bg-white rounded-xl shadow-md border border-slate-200 overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 bg-slate-50/70">
            <h3 className="text-base font-bold text-slate-800 tracking-tight flex items-center gap-2">
              ⏱️ Document Audit Logs & Activity
            </h3>
          </div>
          
          {history.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-400 font-medium">
              No historical signatures logged yet. Try drawing a signature and clicking "Log to Cloud Audit".
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 text-[11px] font-bold text-slate-500 uppercase tracking-wider border-b border-slate-200">
                    <th className="px-6 py-3">Document Name</th>
                    <th className="px-6 py-3">Timestamp Logged</th>
                    <th className="px-6 py-3">Status</th>
                    <th className="px-6 py-3 text-right">Signature Output</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm text-slate-700">
                  {history.map((item) => (
                    <tr key={item.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="px-6 py-4 font-semibold text-slate-800">{item.documentName}</td>
                      <td className="px-6 py-4 text-slate-500 text-xs">
                        {new Date(item.signedAt).toLocaleString()}
                      </td>
                      <td className="px-6 py-4">
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
                          Signed
                        </span>
                      </td>
                      <td className="px-6 py-4 text-right">
                        <img 
                          src={item.signatureImage} 
                          alt="Signature Preview" 
                          className="h-8 max-w-[120px] object-contain border border-slate-200 rounded p-0.5 inline-block bg-slate-50 shadow-sm"
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

      </div>
    </div>
  );
}

export default App;