import React, { useRef, useState, useEffect } from 'react';
import { Search, Clock, CreditCard, X, ScanLine } from 'lucide-react';
import db from '../db/database';
import { usePosStore } from '../stores/posStore';
import { useAuthStore } from '../stores/authStore';
import { useToast } from '../components/common/Toast';
import Modal from '../components/common/Modal';
import { formatCurrency, generateReceiptNo } from '../utils/formatters';
import { calcCartSubtotal, calcCartTotal } from '../utils/calculations';
import { recordIngredientMovement, updateDailySalesSummary } from '../utils/durability';
import { closeRunningBill, deleteRunningBill, loadOpenBills, saveRunningBill } from '../utils/runningBills';
import { adjustIngredientStock } from '../utils/stockAdjustments';
import { formatPaymentLabel } from '../utils/payments';
import { calculateEarnedPoints, calculateRedeemPoints, extractMemberCode, getBirthdayRewardStatus, getRedeemableAmount, isMembershipExpired, writeLoyaltyTransaction } from '../utils/loyalty';
import ProductGrid from '../components/pos/ProductGrid';
import CartPanel from '../components/pos/CartPanel';
import PaymentModal from '../components/pos/PaymentModal';
import ReceiptModal from '../components/pos/ReceiptModal';
import usePosCatalog from '../hooks/usePosCatalog';
import CategoryManager from '../components/products/CategoryManager';
import CatalogState from '../components/products/CatalogState';
import {api,secureBackend} from '../utils/secureApi';
import {pollRetryDelay} from '../utils/polling';
import '../styles/pos.css';

export default function PointOfSale() {
  const catalog=usePosCatalog();
  const products=catalog.data?.products || [],CATEGORIES=catalog.groups;
  const [showCategories,setShowCategories]=useState(false);
  const [category, setCategory] = useState('All');
  const [subCategory, setSubCategory] = useState('All');
  const [search, setSearch] = useState('');
  const [showPayment, setShowPayment] = useState(false);
  const [isProcessingPayment, setIsProcessingPayment] = useState(false);
  const [checkoutKey, setCheckoutKey] = useState(null);
  const [receipt, setReceipt] = useState(null);
  const [customerSearch, setCustomerSearch] = useState('');
  const [customerResults, setCustomerResults] = useState([]);
  const [selectedCustomer, setSelectedCustomer] = useState(null);
  const [loyaltyRedeemAmount, setLoyaltyRedeemAmount] = useState('');
  const [birthdayReward, setBirthdayReward] = useState(false);
  const [showQrScanner, setShowQrScanner] = useState(false);
  const [qrScanError, setQrScanError] = useState('');
  const [runningBills, setRunningBills] = useState([]);
  const [activeBill, setActiveBill] = useState(null);
  const { cart, orderType, orderDiscount, orderDiscountAmount, addItem, clearCart, setCart,kitchenOrder,setKitchenOrder } = usePosStore();
  const [openOrders,setOpenOrders]=useState([]),[sendingKitchen,setSendingKitchen]=useState(false),[loadingOrder,setLoadingOrder]=useState(false);
  const dispatchRef=useRef(null);
  const billLockRef=useRef(false);
  const billRefreshRef=useRef({busy:false,failures:0,nextAttempt:0});
  const [savingBill,setSavingBill]=useState(false);
  const hasFood=cart.some(item=>item.prepStation==='kitchen'&&item.reportingType!=='waste'&&item.reportingType!=='packaging');
  const currentStaff = useAuthStore(s => s.currentStaff);
  const paymentLockRef = useRef(false);
  const videoRef = useRef(null);
  const scannerStreamRef = useRef(null);
  const scannerFrameRef = useRef(null);
  const scannerBusyRef = useRef(false);
  const toast = useToast();

  useEffect(() => {
    refreshBills({background:true});
    const interval = setInterval(()=>refreshBills({background:true}), 10000);
    const onFocus = () => refreshBills({background:true});
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange',onFocus);
    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange',onFocus);
    };
  }, []);
  useEffect(()=>{
    if(catalog.status!=='ready')return;
    if(category!=='All'&&!Object.hasOwn(CATEGORIES,category)){setCategory('All');setSubCategory('All');}
    else if(subCategory!=='All'&&!(CATEGORIES[category]||[]).includes(subCategory))setSubCategory('All');
  },[catalog.data]);

  async function refreshBills({background=false}={}) {
    const poll=billRefreshRef.current;
    if(poll.busy||(background&&(document.hidden||Date.now()<poll.nextAttempt)))return;
    poll.busy=true;
    try{
      const results=await Promise.allSettled([
        loadOpenBills(),
        secureBackend?api('orders',{timeoutMs:15000}):Promise.resolve(null),
      ]);
      const failed=results.find(result=>result.status==='rejected');
      if(failed)throw failed.reason;
      const [bills,orders]=results.map(result=>result.value);
      setRunningBills(bills);if(secureBackend)setOpenOrders(orders);
      poll.failures=0;poll.nextAttempt=0;
    }catch(e){
      poll.failures++;poll.nextAttempt=Date.now()+pollRetryDelay(poll.failures);
      if(!background||poll.failures===1)toast(e.message,'error');
    }finally{poll.busy=false;}
  }
  function ensureOrder(){
    if(kitchenOrder)return kitchenOrder;
    const id=crypto.randomUUID();const label=activeBill?.tableName || (hasFood&&orderType==='Dine In'?window.prompt('Table name / number?'):`Order ${id.slice(0,6).toUpperCase()}`);
    if(!label?.trim())return null;
    const order={id,label:label.trim(),revision:0};setKitchenOrder(order);return order;
  }
  async function sendKitchen(){
    if(sendingKitchen||paymentLockRef.current)return;
    const order=ensureOrder();if(!order)return;setSendingKitchen(true);
    try{const payload={label:order.label,orderType,items:cart,billId:activeBill?.id || null,orderDiscount,orderDiscountAmount};const fingerprint=JSON.stringify({orderId:order.id,order:payload});if(dispatchRef.current?.fingerprint!==fingerprint)dispatchRef.current={fingerprint,key:crypto.randomUUID()};
      const saved=await api('orders/dispatch',{method:'POST',body:{orderId:order.id,revision:order.revision,order:payload,dispatchKey:dispatchRef.current.key}});setKitchenOrder(saved);
      if(activeBill)setActiveBill(await db.runningBills.get(activeBill.id));
      await refreshBills();toast('Kitchen received the order.','success');
    }catch(e){toast(e.message,'error');}finally{setSendingKitchen(false);}
  }
  async function loadKitchenOrder(order){
    if(cart.length&&!window.confirm('Replace the current cart with this saved order?'))return;
    setLoadingOrder(true);try{setCart(order.items,order.order_type,Number(order.order_discount || 0),0,Number(order.order_discount_amount || 0),0);setKitchenOrder(order);setActiveBill(order.running_bill_id?await db.runningBills.get(order.running_bill_id):null);}catch(error){toast(error.message,'error');}finally{setLoadingOrder(false);}
  }
  async function cancelKitchenOrder(){
    if(!kitchenOrder || sendingKitchen)return;
    const reason=window.prompt('Cancellation reason? The kitchen must acknowledge sent items.');if(!reason)return;
    setSendingKitchen(true);
    try{await api('orders/cancel',{method:'POST',body:{orderId:kitchenOrder.id,reason}});clearCart();await refreshBills();toast('Cancellation sent to the kitchen.','info');}
    catch(error){toast(error.message,'error');}finally{setSendingKitchen(false);}
  }

  async function getCustomerFromScan(value) {
    const code = extractMemberCode(value);
    if (!code) throw new Error('No membership code found in QR.');
    const card = await db.membershipCards.where('cardCode').equals(code).first();
    if (card && card.status !== 'active') throw new Error(`Membership card is ${card.status}.`);
    const customer = card?.customerId ? await db.customers.get(card.customerId) : await db.customers.where('memberCode').equals(code).first();
    if (!customer) throw new Error('Membership card is not registered yet.');
    if (customer.status === 'inactive') throw new Error('Membership is inactive.');
    if (isMembershipExpired(customer)) throw new Error('Membership is expired.');
    return customer;
  }

  async function searchCustomers(query) {
    setCustomerSearch(query);
    if (!query.trim()) {
      setCustomerResults([]);
      return;
    }
    const q = query.trim();
    const code = extractMemberCode(q);
    const [byCard, byCode, byName, byPhone] = await Promise.all([
      db.membershipCards.where('cardCode').equals(code).first(),
      db.customers.query({ filters: [{ field: 'memberCode', op: 'ilike', value: `%${code || q}%` }], limit: 5 }),
      db.customers.query({ filters: [{ field: 'name', op: 'ilike', value: `%${q}%` }], limit: 5 }),
      db.customers.query({ filters: [{ field: 'phone', op: 'ilike', value: `%${q}%` }], limit: 5 }),
    ]);
    const cardCustomer = byCard?.customerId ? await db.customers.get(byCard.customerId) : null;
    const unique = [cardCustomer, ...byCode, ...byName, ...byPhone].filter(Boolean).filter((customer, index, arr) => arr.findIndex(c => c.id === customer.id) === index);
    setCustomerResults(unique.filter(customer => customer.status !== 'inactive' && !isMembershipExpired(customer)).slice(0, 8));
  }

  function selectCustomer(customer) {
    setSelectedCustomer(customer);
    setCustomerSearch('');
    setCustomerResults([]);
    setLoyaltyRedeemAmount('');
    setBirthdayReward(false);
  }

  function clearCustomer() {
    setSelectedCustomer(null);
    setCustomerSearch('');
    setCustomerResults([]);
    setLoyaltyRedeemAmount('');
    setBirthdayReward(false);
  }

  function stopQrScanner() {
    if (scannerFrameRef.current) cancelAnimationFrame(scannerFrameRef.current);
    scannerFrameRef.current = null;
    scannerBusyRef.current = false;
    scannerStreamRef.current?.getTracks().forEach(track => track.stop());
    scannerStreamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
  }

  async function handleQrValue(value) {
    if (scannerBusyRef.current) return;
    scannerBusyRef.current = true;
    try {
      const customer = await getCustomerFromScan(value);
      selectCustomer(customer);
      toast(`Member selected: ${customer.name}`, 'success');
      setShowQrScanner(false);
    } catch (error) {
      setQrScanError(error.message || 'Could not read this membership QR.');
      scannerBusyRef.current = false;
    }
  }

  useEffect(() => {
    if (!showQrScanner) {
      stopQrScanner();
      return;
    }

    let cancelled = false;
    async function startScanner() {
      setQrScanError('');
      if (!navigator.mediaDevices?.getUserMedia) {
        setQrScanError('Camera access is not available in this browser.');
        return;
      }
      if (!window.BarcodeDetector) {
        setQrScanError('Camera QR scanning is not supported here. Use Chrome on Android or search the member manually.');
        return;
      }
      try {
        const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach(track => track.stop());
          return;
        }
        scannerStreamRef.current = stream;
        if (!videoRef.current) return;
        videoRef.current.srcObject = stream;
        await videoRef.current.play();

        const scanFrame = async () => {
          if (cancelled || !videoRef.current || scannerBusyRef.current) return;
          try {
            const codes = await detector.detect(videoRef.current);
            const value = codes?.[0]?.rawValue;
            if (value) {
              await handleQrValue(value);
              return;
            }
          } catch (error) {
            setQrScanError('Could not read the camera frame. Try better lighting or use manual search.');
          }
          scannerFrameRef.current = requestAnimationFrame(scanFrame);
        };
        scannerFrameRef.current = requestAnimationFrame(scanFrame);
      } catch (error) {
        setQrScanError('Camera permission was blocked or no camera was found.');
      }
    }

    startScanner();
    return () => {
      cancelled = true;
      stopQrScanner();
    };
  }, [showQrScanner]);

  async function saveBill() {
    if (cart.length === 0 || billLockRef.current) return;
    const tableName = activeBill?.tableName || window.prompt('Table name / number?');
    if (!tableName) return;
    billLockRef.current=true;setSavingBill(true);
    const items = cart.map(i => ({ ...i, note: (i.note || '').trim() }));
    try {
      const id = await saveRunningBill({
        billId: activeBill?.id,
        tableName,
        items,
        orderType,
        orderDiscount,
        orderMarkup: 0,
        orderDiscountAmount,
        orderMarkupAmount: 0,
        total: calcCartTotal(cart, orderDiscount, 0, orderDiscountAmount, 0),
        staff: currentStaff,
        expectedUpdatedAt: activeBill?.updatedAt,
      });
      if(secureBackend){setActiveBill(await db.runningBills.get(id));if(kitchenOrder&&!kitchenOrder.running_bill_id)await api('orders/link-bill',{method:'POST',body:{orderId:kitchenOrder.id,billId:id,revision:kitchenOrder.revision}});}
      setActiveBill({ ...(activeBill || {}), id, tableName, items, orderType, orderDiscount, orderMarkup: 0, orderDiscountAmount, orderMarkupAmount: 0, total: calcCartTotal(cart, orderDiscount, 0, orderDiscountAmount, 0), staffName: currentStaff?.name, updatedAt: Date.now() });
      await refreshBills();
      toast(activeBill ? 'Running bill updated' : 'Running bill saved', 'success');
      clearCart();
      setActiveBill(null);
    } catch (error) {
      await refreshBills();
      toast(error.message || 'Running bill changed on another device. Reload it and try again.', 'error');
    } finally {billLockRef.current=false;setSavingBill(false);}
  }

  async function loadBill(bill) {
    setKitchenOrder(null);
    setActiveBill(bill);
    setCart(bill.items || [], bill.orderType || 'Dine In', bill.orderDiscount || 0, 0, bill.orderDiscountAmount || 0, 0);
    if(secureBackend){setLoadingOrder(true);try{const [order]=await api(`orders?billId=${bill.id}`);setKitchenOrder(order || null);}catch(e){toast(e.message,'error');}finally{setLoadingOrder(false);}}
  }

  async function closeBill() {
    if (!activeBill) return;
    if (!window.confirm(`Close running bill for ${activeBill.tableName}? This will discard the open tab without charging.`)) return;
    try {
    if(secureBackend&&kitchenOrder){const reason=window.prompt('Cancellation reason? The kitchen must acknowledge sent items.');if(!reason)return;await api('orders/cancel',{method:'POST',body:{orderId:kitchenOrder.id,reason}});}
    await deleteRunningBill(activeBill.id);
    clearCart();
    setActiveBill(null);
    await refreshBills();
    toast('Running bill closed', 'info');
    } catch(error) {toast(error.message || 'Could not close this tab. Refresh and retry.','error');}
  }

  function createCheckoutKey() {
    if (window.crypto?.randomUUID) return window.crypto.randomUUID();
    return `checkout-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }

  function openPayment() {
    if (cart.length === 0 || showPayment || isProcessingPayment || loadingOrder || sendingKitchen) return;
    if(secureBackend&&!ensureOrder())return;
    setCheckoutKey(createCheckoutKey());
    setShowPayment(true);
  }

  async function handlePayment(paymentLines, cashReceived,proofs={}) {
    if (paymentLockRef.current) return;
    paymentLockRef.current = true;
    setIsProcessingPayment(true);
    try {
      const orderTotal = Math.round(calcCartTotal(cart, orderDiscount, 0, orderDiscountAmount, 0)*100)/100;
      const maxLoyaltyDiscount = selectedCustomer ? getRedeemableAmount(selectedCustomer, orderTotal) : 0;
      const loyaltyDiscount = Math.min(maxLoyaltyDiscount, Math.max(0, Number(loyaltyRedeemAmount || 0)));
      const loyaltyRedeemed = calculateRedeemPoints(loyaltyDiscount);
      const total = Math.max(0, orderTotal - loyaltyDiscount);
      const loyaltyEarned = selectedCustomer ? calculateEarnedPoints(total) : 0;
      const birthdayStatus = selectedCustomer ? getBirthdayRewardStatus(selectedCustomer) : { eligible: false };
      const birthdayRewardRedeemed = Boolean(selectedCustomer && birthdayReward && birthdayStatus.eligible);
      const cleanPaymentLines = paymentLines.map(line => ({ method: line.method, amount: Math.round(Number(line.amount || 0)*100)/100 })).filter(line => line.amount > 0);
      const paidTotal = Math.round(cleanPaymentLines.reduce((sum, line) => sum + line.amount, 0)*100)/100;
      if (paidTotal < total) throw new Error('Payment is not complete yet.');
      if (paidTotal > total && !cleanPaymentLines.some(line => line.method === 'Cash')) throw new Error('Only cash payments can be above the amount due.');
      const changeDue = Math.max(0, paidTotal - total);
      const appliedPaymentLines = cleanPaymentLines
        .map(line => line.method === 'Cash' ? { ...line, amount: Math.max(0, line.amount - changeDue) } : line)
        .filter(line => line.amount > 0);
      const method = appliedPaymentLines.length ? formatPaymentLabel(appliedPaymentLines) : 'Loyalty';
      const receiptNo = generateReceiptNo();
      const currentCheckoutKey = checkoutKey || createCheckoutKey();
      const items = cart.map(i => ({ ...i, note: (i.note || '').trim() }));
      const txn = {
        receiptNo, checkoutKey: currentCheckoutKey, datetime: Date.now(), orderType,
        items, paymentMethod: method,
        paymentLines: appliedPaymentLines,
        orderDiscount, orderMarkup: 0, orderDiscountAmount, orderMarkupAmount: 0, subtotal: calcCartSubtotal(cart),
        customerId: selectedCustomer?.id || null, customerName: selectedCustomer?.name || null, memberCode: selectedCustomer?.memberCode || null,
        loyaltyEarned, loyaltyRedeemed, loyaltyDiscount, birthdayRewardRedeemed,
        total, cashReceived,
        staffId: currentStaff?.id, staffName: currentStaff?.name, status: 'completed',
      };
      if(secureBackend){
        const order=ensureOrder();if(!order)throw new Error('Order label required.');
        const saved=await api('checkout',{method:'POST',body:{...txn,paymentLines:cleanPaymentLines,proofs,orderId:order.id,orderLabel:order.label,orderRevision:order.revision,dispatchKey:currentCheckoutKey,billId:activeBill?.id || null,expectedBillUpdatedAt:activeBill?.updatedAt || null}});
        setReceipt(saved);setShowPayment(false);setCheckoutKey(null);clearCart();setActiveBill(null);clearCustomer();refreshBills();toast('Payment completed. Food was sent to the kitchen.','success');return;
      }
      let transactionId;
      try {
        transactionId = await db.transactions.add(txn);
      } catch (error) {
        if (error?.code === '23505') {
          throw new Error('This payment is already being processed.');
        }
        const message = String(error?.message || '');
        const canUseLegacyInsert = error?.code === 'PGRST204' || error?.code === '42703' || message.includes('checkoutKey');
        if (!canUseLegacyInsert) throw error;
        if (selectedCustomer) {
          throw new Error('Membership database migration is required before charging member sales.');
        }
        const { checkoutKey: _checkoutKey, paymentLines: _paymentLines, customerId: _customerId, customerName: _customerName, memberCode: _memberCode, loyaltyEarned: _loyaltyEarned, loyaltyRedeemed: _loyaltyRedeemed, loyaltyDiscount: _loyaltyDiscount, birthdayRewardRedeemed: _birthdayRewardRedeemed, orderDiscount: _orderDiscount, orderMarkup: _orderMarkup, orderDiscountAmount: _orderDiscountAmount, orderMarkupAmount: _orderMarkupAmount, subtotal: _subtotal, ...legacyTxn } = txn;
        transactionId = await db.transactions.add(legacyTxn);
      }
      const savedTxn = { ...txn, id: transactionId };
      const summaryUpdated = await updateDailySalesSummary(savedTxn);
      if (selectedCustomer && (loyaltyEarned || loyaltyRedeemed || birthdayRewardRedeemed)) {
        if (loyaltyRedeemed) {
          await writeLoyaltyTransaction({
            customer: selectedCustomer,
            transactionId,
            receiptNo,
            type: 'REDEEM',
            points: -loyaltyRedeemed,
            amount: loyaltyDiscount,
            details: `Redeemed ${loyaltyRedeemed} points for ${formatCurrency(loyaltyDiscount)} discount`,
            staff: currentStaff,
          });
        }
        if (loyaltyEarned) {
          await writeLoyaltyTransaction({
            customer: selectedCustomer,
            transactionId,
            receiptNo,
            type: 'EARN',
            points: loyaltyEarned,
            amount: total,
            details: `Earned from sale ${receiptNo}`,
            staff: currentStaff,
          });
        }
        if (birthdayRewardRedeemed) {
          const year = new Date().getFullYear();
          await db.customers.update(selectedCustomer.id, { birthdayRewardYear: year, updatedAt: Date.now() });
          await db.loyaltyTransactions.add({
            customerId: selectedCustomer.id,
            customerName: selectedCustomer.name,
            memberCode: selectedCustomer.memberCode,
            transactionId,
            receiptNo,
            type: 'BIRTHDAY_REWARD',
            points: 0,
            amount: 0,
            beforePoints: Number(selectedCustomer.pointsBalance || 0),
            afterPoints: Number(selectedCustomer.pointsBalance || 0),
            details: 'Birthday month reward redeemed: free cake slice and coffee',
            staffId: currentStaff?.id,
            staffName: currentStaff?.name,
            datetime: Date.now(),
          });
        }
      }
      if (activeBill) await closeRunningBill(activeBill.id, transactionId);

      // Deduct ingredients
      for (const item of cart) {
        const links = await db.productIngredients.where('productId').equals(item.productId).toArray();
        for (const link of links) {
          const ing = await db.ingredients.get(link.ingredientId);
          if (ing) {
            const deducted = link.quantity * item.quantity;
            const { beforeStock, afterStock } = await adjustIngredientStock(ing, -deducted);
            await db.auditLog.add({
              action: 'DEDUCT',
              entity: ing.name,
              entityId: link.ingredientId,
              staffId: currentStaff?.id,
              staffName: currentStaff?.name,
              datetime: Date.now(),
              details: `Deducted ${deducted}${ing.unit} for ${item.quantity} x ${item.name} (${receiptNo}); stock ${beforeStock}${ing.unit} -> ${afterStock}${ing.unit}`
            });
            const movementRecorded = await recordIngredientMovement({
              ingredient: ing,
              ingredientId: link.ingredientId,
              transactionId,
              receiptNo,
              type: 'DEDUCT',
              quantity: deducted,
              beforeStock,
              afterStock,
              staff: currentStaff,
              productName: item.name,
            });
            if (!movementRecorded) {
              await db.auditLog.add({
                action: 'LEDGER_ERROR',
                entity: ing.name,
                entityId: link.ingredientId,
                staffId: currentStaff?.id,
                staffName: currentStaff?.name,
                datetime: Date.now(),
                details: `Ingredient movement ledger write failed for ${receiptNo}`
              });
            }
          }
        }

        // Deduct inventory items (cups, lids, etc.)
        const invLinks = await db.productInventory.where('productId').equals(item.productId).toArray();
        for (const link of invLinks) {
          const inv = await db.inventory.get(link.inventoryId);
          if (inv) {
            await db.inventory.update(link.inventoryId, { inStock: Math.max(0, inv.inStock - link.quantity * item.quantity) });
          }
        }
      }

      setReceipt(savedTxn);
      setShowPayment(false);
      setCheckoutKey(null);
      clearCart();
      setActiveBill(null);
      clearCustomer();
      refreshBills();
      toast(summaryUpdated ? 'Transaction completed!' : 'Transaction completed, but summary update failed. Check Maintenance.', summaryUpdated ? 'success' : 'error');
    } catch (error) {
      console.error('Payment failed:', error);
      toast(error.message || 'Could not complete transaction. Please try again or check the connection.', 'error');
    } finally {
      paymentLockRef.current = false;
      setIsProcessingPayment(false);
    }
  }

  if(catalog.status!=='ready'&&!showCategories&&!showPayment&&!receipt&&!showQrScanner)return <CatalogState catalog={catalog}/>;
  return (
    <div className="pos-layout">
      <div className="pos-menu" inert={showPayment || isProcessingPayment || sendingKitchen || loadingOrder || savingBill ? '' : undefined}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: 16 }}>
          {secureBackend&&openOrders.filter(order=>!order.running_bill_id).length>0&&<div className="running-bills"><strong>Unpaid kitchen orders</strong>{openOrders.filter(order=>!order.running_bill_id).map(order=><button className="btn btn-secondary" key={order.id} onClick={()=>loadKitchenOrder(order)}>{order.label} · load order</button>)}</div>}
          {kitchenOrder&&<div className="order-kitchen-status"><strong>{kitchenOrder.label}</strong>{kitchenOrder.sent_items?'Saved in kitchen · additions send separately':'Not sent yet'} · <a href="#/kitchen">View kitchen tickets</a></div>}
          {runningBills.length > 0 && (
            <div className="running-bills">
              <div className="text-sm text-muted" style={{ fontWeight: 700, textTransform: 'uppercase' }}>Running Bills</div>
              <div className="running-bill-list">
                {runningBills.map(bill => (
                  <button key={bill.id} className={`running-bill ${activeBill?.id === bill.id ? 'active' : ''}`} onClick={() => loadBill(bill)}>
                    <Clock size={14} />
                    <span>Table {bill.tableName}</span>
                    <strong>{formatCurrency(bill.total || 0)}</strong>
                  </button>
                ))}
              </div>
            </div>
          )}
          {secureBackend&&currentStaff?.role==='owner'&&<button className="btn btn-secondary" style={{alignSelf:'flex-start',minHeight:48}} onClick={()=>setShowCategories(true)}>Manage categories</button>}
          <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
            <div className="tabs" style={{ marginBottom: 0 }}>
              {['All', ...Object.keys(CATEGORIES)].map(c => (
                <button key={c} className={`tab ${category === c ? 'active' : ''}`} onClick={() => { setCategory(c); setSubCategory('All'); }}>{c}</button>
              ))}
            </div>
            <div className="search-bar">
              <Search size={16} />
              <input placeholder="Search products..." value={search} onChange={e => setSearch(e.target.value)} />
            </div>
          </div>

          {category !== 'All' && CATEGORIES[category] && (
            <div className="tabs" style={{ marginBottom: 0, padding: '4px 8px', background: 'var(--bg-card)', borderRadius: 'var(--radius-sm)' }}>
              {['All', ...CATEGORIES[category]].map(sc => (
                <button 
                  key={sc} 
                  className={`tab ${subCategory === sc ? 'active' : ''}`} 
                  onClick={() => setSubCategory(sc)}
                  style={{ padding: '6px 12px', fontSize: '0.75rem' }}
                >
                  {sc}
                </button>
              ))}
            </div>
          )}
          <div className="loyalty-panel">
            <div className="loyalty-member-row">
              <div className="text-sm text-muted" style={{ fontWeight: 700, textTransform: 'uppercase' }}><CreditCard size={14} /> Member</div>
              {selectedCustomer && <button className="btn btn-ghost btn-sm" onClick={clearCustomer}><X size={14} /> Remove</button>}
            </div>
            {selectedCustomer ? (
              <div style={{ display: 'grid', gap: 8 }}>
                <div className="flex-between">
                  <div>
                    <div style={{ fontWeight: 700 }}>{selectedCustomer.name}</div>
                    <div className="text-muted text-sm">{selectedCustomer.memberCode} - {selectedCustomer.pointsBalance || 0} pts</div>
                  </div>
                  <span className="badge badge-success">Active</span>
                </div>
                {getBirthdayRewardStatus(selectedCustomer).eligible ? (
                  <label className="checkbox-row">
                    <input type="checkbox" checked={birthdayReward} onChange={e => setBirthdayReward(e.target.checked)} />
                    <span>Redeem birthday reward: free cake slice and coffee</span>
                  </label>
                ) : (
                  <div className="text-muted text-sm">Birthday promo: {getBirthdayRewardStatus(selectedCustomer).reason}</div>
                )}
                <div className="form-row">
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label className="form-label">Redeem PHP</label>
                    <input className="form-input" type="number" min="0" max={getRedeemableAmount(selectedCustomer, calcCartTotal(cart, orderDiscount, 0, orderDiscountAmount, 0))} value={loyaltyRedeemAmount} onChange={e => setLoyaltyRedeemAmount(e.target.value)} placeholder="0" />
                  </div>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label className="form-label">Available</label>
                    <div className="form-input" style={{ background: 'var(--bg-card)' }}>{formatCurrency(getRedeemableAmount(selectedCustomer, calcCartTotal(cart, orderDiscount, 0, orderDiscountAmount, 0)))}</div>
                  </div>
                </div>
              </div>
            ) : (
              <div style={{ position: 'relative' }}>
                <div className="member-search-row">
                  <div className="search-bar" style={{ maxWidth: '100%', width: '100%' }}>
                    <Search size={16} />
                    <input placeholder="Search member name, phone, or card code..." value={customerSearch} onChange={e => searchCustomers(e.target.value)} />
                  </div>
                  <button className="btn btn-primary btn-sm" onClick={() => setShowQrScanner(true)}><ScanLine size={14} /> Scan</button>
                </div>
                {customerResults.length > 0 && (
                  <div className="card" style={{ position: 'absolute', left: 0, right: 0, top: 'calc(100% + 6px)', zIndex: 20, padding: 8 }}>
                    {customerResults.map(customer => (
                      <button key={customer.id} className="btn btn-ghost w-full" style={{ justifyContent: 'space-between' }} onClick={() => selectCustomer(customer)}>
                        <span>{customer.name}</span>
                        <span className="text-muted text-sm">{customer.pointsBalance || 0} pts</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
        <ProductGrid products={products} category={category} subCategory={subCategory} searchQuery={search} onAdd={addItem} />
      </div>
      <CartPanel onSendKitchen={secureBackend&&(hasFood||kitchenOrder?.sent_items?.length)?sendKitchen:null} onCancelKitchen={secureBackend&&kitchenOrder?.revision>0&&!activeBill?cancelKitchenOrder:null} kitchenOrder={kitchenOrder} sendingKitchen={sendingKitchen} onCharge={openPayment} activeBill={activeBill} onSaveBill={saveBill} onCloseBill={closeBill} checkoutDisabled={showPayment || isProcessingPayment || loadingOrder || sendingKitchen || savingBill} loyaltyCustomer={selectedCustomer} loyaltyDiscount={Math.min(selectedCustomer ? getRedeemableAmount(selectedCustomer, calcCartTotal(cart, orderDiscount, 0, orderDiscountAmount, 0)) : 0, Math.max(0, Number(loyaltyRedeemAmount || 0)))} />
      {showQrScanner && (
        <Modal title="Scan Membership QR" onClose={() => setShowQrScanner(false)} footer={
          <>
            <button className="btn btn-secondary" onClick={() => setShowQrScanner(false)}>Close</button>
          </>
        }>
          <div className="qr-scanner">
            <video ref={videoRef} className="qr-scanner-video" muted playsInline autoPlay />
            <div className="qr-scanner-frame"><ScanLine size={32} /></div>
          </div>
          <p className="text-center text-muted text-sm" style={{ marginTop: 12 }}>Point the camera at the member card QR code.</p>
          {qrScanError && <div className="alert-banner alert-warning" style={{ marginTop: 12 }}><span>{qrScanError}</span></div>}
        </Modal>
      )}
      {showPayment && <PaymentModal checkoutKey={checkoutKey} sendFood={secureBackend&&hasFood} total={Math.max(0, calcCartTotal(cart, orderDiscount, 0, orderDiscountAmount, 0) - Math.min(selectedCustomer ? getRedeemableAmount(selectedCustomer, calcCartTotal(cart, orderDiscount, 0, orderDiscountAmount, 0)) : 0, Math.max(0, Number(loyaltyRedeemAmount || 0))))} onConfirm={handlePayment} onClose={() => { if (!isProcessingPayment) setShowPayment(false); }} isProcessing={isProcessingPayment} />}
      {receipt && <ReceiptModal transaction={receipt} onClose={() => setReceipt(null)} />}
      {showCategories&&<CategoryManager onClose={()=>setShowCategories(false)}/>}
    </div>
  );
}
