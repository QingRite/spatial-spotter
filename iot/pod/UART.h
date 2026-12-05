/*
 * Spatial Spotter — Tier 3 Optional IoT Thermal Wake-Up Pod
 * STBLE (BlueNRG-MS) Nordic UART Service (NUS) Compatibility Layer
 *
 * Adapted for TinyCircuits BLE TinyShield (ASD2116, ST BlueNRG-MS / SPBTLE-RF)
 * using the standard TinyCircuits STBLE library while keeping exact drop-in
 * compatibility with Nordic nRF8001 UART sketches:
 *   - BLEsetup()
 *   - aci_loop()
 *   - lib_aci_send_data(PIPE_UART_OVER_BTLE_UART_TX_TX, buf, len)
 *   - ble_rx_buffer[21], ble_rx_buffer_len, ble_connection_state
 *
 * Nordic UART Service (NUS) 128-bit UUIDs (standard Web Bluetooth compatible):
 *   Service: 6e400001-b5a3-f393-e0a9-e50e24dcca9e
 *   RX Char: 6e400002-b5a3-f393-e0a9-e50e24dcca9e (Central -> Pod, Write / WriteNoResp)
 *   TX Char: 6e400003-b5a3-f393-e0a9-e50e24dcca9e (Pod -> Central, Notify, <=20 bytes)
 *
 * Note: If using an older Rev 1/2 ASD2116 BLE TinyShield with a Nordic nRF8001
 * chip instead of ST BlueNRG-MS, replace this tab with TinyCircuits' nRF8001
 * UART.h — pod.ino uses the exact same API surface.
 */

#ifndef SPATIAL_SPOTTER_BLE_UART_H
#define SPATIAL_SPOTTER_BLE_UART_H

#include <SPI.h>
#include <STBLE.h>

#ifndef BLE_DEBUG
#define BLE_DEBUG false
#endif

#ifndef BLE_MAX_PACKET_LEN
#define BLE_MAX_PACKET_LEN 20
#endif

// Shared state symbols defined in pod.ino
extern uint8_t ble_rx_buffer[21];
extern uint8_t ble_rx_buffer_len;
extern uint8_t ble_connection_state;

#ifndef PIPE_UART_OVER_BTLE_UART_TX_TX
#define PIPE_UART_OVER_BTLE_UART_TX_TX 0
#endif

// Internal GATT/GAP state
static uint16_t s_uartServHandle = 0;
static uint16_t s_uartTXCharHandle = 0;
static uint16_t s_uartRXCharHandle = 0;
static volatile uint8_t s_bleSetConnectable = 1;
static volatile uint16_t s_bleConnHandle = 0;
static volatile uint8_t s_bleConnected = 0;
static volatile uint8_t s_bleNotificationEnabled = 0;

// 128-bit UUIDs stored in little-endian byte order as required by BlueNRG-MS
// Service: 6e400001-b5a3-f393-e0a9-e50e24dcca9e
static const uint8_t NUS_SERVICE_UUID[16] = {
  0x9E, 0xCA, 0xDC, 0x24, 0x0E, 0xE5, 0xA9, 0xE0,
  0x93, 0xF3, 0xA3, 0xB5, 0x01, 0x00, 0x40, 0x6E
};

// RX Characteristic (Write from browser/central): 6e400002-b5a3-f393-e0a9-e50e24dcca9e
static const uint8_t NUS_RX_CHAR_UUID[16] = {
  0x9E, 0xCA, 0xDC, 0x24, 0x0E, 0xE5, 0xA9, 0xE0,
  0x93, 0xF3, 0xA3, 0xB5, 0x02, 0x00, 0x40, 0x6E
};

// TX Characteristic (Notify to browser/central): 6e400003-b5a3-f393-e0a9-e50e24dcca9e
static const uint8_t NUS_TX_CHAR_UUID[16] = {
  0x9E, 0xCA, 0xDC, 0x24, 0x0E, 0xE5, 0xA9, 0xE0,
  0x93, 0xF3, 0xA3, 0xB5, 0x03, 0x00, 0x40, 0x6E
};

static tBleStatus addSpatialSpotterUartService() {
  tBleStatus ret;
  uint8_t uuid[16];

  memcpy(uuid, NUS_SERVICE_UUID, 16);
  ret = aci_gatt_add_serv(
    UUID_TYPE_128,
    uuid,
    PRIMARY_SERVICE,
    7,
    &s_uartServHandle
  );
  if (ret != BLE_STATUS_SUCCESS) {
    return BLE_STATUS_ERROR;
  }

  // RX Characteristic (Browser -> Pod, <=20 bytes per write)
  memcpy(uuid, NUS_RX_CHAR_UUID, 16);
  ret = aci_gatt_add_char(
    s_uartServHandle,
    UUID_TYPE_128,
    uuid,
    BLE_MAX_PACKET_LEN,
    CHAR_PROP_WRITE | CHAR_PROP_WRITE_WITHOUT_RESP,
    ATTR_PERMISSION_NONE,
    GATT_NOTIFY_ATTRIBUTE_WRITE,
    16,
    1,
    &s_uartRXCharHandle
  );
  if (ret != BLE_STATUS_SUCCESS) {
    return BLE_STATUS_ERROR;
  }

  // TX Characteristic (Pod -> Browser, <=20 bytes per notify)
  memcpy(uuid, NUS_TX_CHAR_UUID, 16);
  ret = aci_gatt_add_char(
    s_uartServHandle,
    UUID_TYPE_128,
    uuid,
    BLE_MAX_PACKET_LEN,
    CHAR_PROP_NOTIFY,
    ATTR_PERMISSION_NONE,
    GATT_DONT_NOTIFY_EVENTS,
    16,
    1,
    &s_uartTXCharHandle
  );
  if (ret != BLE_STATUS_SUCCESS) {
    return BLE_STATUS_ERROR;
  }

  return BLE_STATUS_SUCCESS;
}

static void setPodDiscoverable() {
  // Complete Local Name AD structure: [AD_TYPE_COMPLETE_LOCAL_NAME, 'S','p','o','t','t','e','r','P','o','d']
  static char localName[] = {
    AD_TYPE_COMPLETE_LOCAL_NAME,
    'S', 'p', 'o', 't', 't', 'e', 'r', 'P', 'o', 'd'
  };

  // Scan Response advertises the 128-bit Nordic UART Service UUID so Chrome Web Bluetooth
  // filters by { services: ['6e400001-b5a3-f393-e0a9-e50e24dcca9e'] } match immediately.
  static uint8_t scanRespData[18] = {
    17, // length of following field
    AD_TYPE_128_BIT_SERV_UUID_CMPLT_LIST,
    0x9E, 0xCA, 0xDC, 0x24, 0x0E, 0xE5, 0xA9, 0xE0,
    0x93, 0xF3, 0xA3, 0xB5, 0x01, 0x00, 0x40, 0x6E
  };

  hci_le_set_scan_resp_data(sizeof(scanRespData), scanRespData);
  aci_gap_set_discoverable(
    ADV_IND,
    0x0080, // ~80 ms min advertising interval
    0x0100, // ~160 ms max advertising interval
    PUBLIC_ADDR,
    NO_WHITE_LIST_USE,
    sizeof(localName),
    localName,
    0,
    NULL,
    0,
    0
  );
}

static void bleOnConnectionComplete(uint8_t addr[6], uint16_t handle) {
  (void)addr;
  s_bleConnected = 1;
  s_bleConnHandle = handle;
  s_bleNotificationEnabled = 0;
  ble_connection_state = 1;
}

static void bleOnDisconnectionComplete() {
  s_bleConnected = 0;
  s_bleNotificationEnabled = 0;
  s_bleSetConnectable = 1;
  ble_connection_state = 0;
}

static void bleOnAttributeModified(uint16_t handle, uint8_t dataLength, uint8_t* attData) {
  if (handle == (uint16_t)(s_uartRXCharHandle + 1)) {
    uint8_t copyLen = dataLength > BLE_MAX_PACKET_LEN ? BLE_MAX_PACKET_LEN : dataLength;
    for (uint8_t i = 0; i < copyLen; i++) {
      ble_rx_buffer[i] = attData[i];
    }
    ble_rx_buffer[copyLen] = '\0';
    ble_rx_buffer_len = copyLen;
  } else if (handle == (uint16_t)(s_uartTXCharHandle + 2)) {
    // Client Characteristic Configuration Descriptor (CCCD) for TX notifications
    s_bleNotificationEnabled = (dataLength >= 1 && attData[0] == 0x01) ? 1 : 0;
  }
}

// Required global callback invoked by TinyCircuits STBLE HCI layer
void HCI_Event_CB(void* pckt) {
  hci_uart_pckt* hciPckt = (hci_uart_pckt*)pckt;
  if (hciPckt->type != HCI_EVENT_PKT) {
    return;
  }

  hci_event_pckt* eventPckt = (hci_event_pckt*)hciPckt->data;
  switch (eventPckt->evt) {
    case EVT_DISCONN_COMPLETE:
      bleOnDisconnectionComplete();
      break;

    case EVT_LE_META_EVENT: {
      evt_le_meta_event* evt = (evt_le_meta_event*)eventPckt->data;
      if (evt->subevent == EVT_LE_CONN_COMPLETE) {
        evt_le_connection_complete* cc = (evt_le_connection_complete*)evt->data;
        bleOnConnectionComplete(cc->peer_bdaddr, cc->handle);
      }
      break;
    }

    case EVT_VENDOR: {
      evt_blue_aci* blueEvt = (evt_blue_aci*)eventPckt->data;
      if (blueEvt->ecode == EVT_BLUE_GATT_ATTRIBUTE_MODIFIED) {
        evt_gatt_attr_modified_IDB05A1* evt =
          (evt_gatt_attr_modified_IDB05A1*)blueEvt->data;
        bleOnAttributeModified(evt->attr_handle, evt->data_length, evt->att_data);
      }
      break;
    }

    default:
      break;
  }
}

inline int BLEsetup() {
  uint8_t bdaddr[] = { 0x12, 0x34, 0x00, 0xE1, 0x80, 0x02 };
  static char devName[] = "SpotterPod";
  uint16_t serviceHandle = 0;
  uint16_t devNameCharHandle = 0;
  uint16_t appearanceCharHandle = 0;

  HCI_Init();
  BNRG_SPI_Init();
  BlueNRG_RST();

  tBleStatus ret = aci_hal_write_config_data(
    CONFIG_DATA_PUBADDR_OFFSET,
    CONFIG_DATA_PUBADDR_LEN,
    bdaddr
  );
  if (ret != BLE_STATUS_SUCCESS) {
    return -1;
  }

  ret = aci_gatt_init();
  if (ret != BLE_STATUS_SUCCESS) {
    return -2;
  }

  ret = aci_gap_init_IDB05A1(
    GAP_PERIPHERAL_ROLE_IDB05A1,
    0,
    0x0A,
    &serviceHandle,
    &devNameCharHandle,
    &appearanceCharHandle
  );
  if (ret != BLE_STATUS_SUCCESS) {
    return -3;
  }

  aci_gatt_update_char_value(
    serviceHandle,
    devNameCharHandle,
    0,
    strlen(devName),
    (uint8_t*)devName
  );

  // Set output power to 0 dBm (reliable gym-rack range without excess draw)
  aci_hal_set_tx_power_level(1, 4);

  ret = addSpatialSpotterUartService();
  if (ret != BLE_STATUS_SUCCESS) {
    return -4;
  }

  s_bleSetConnectable = 1;
  s_bleConnected = 0;
  ble_connection_state = 0;
  return 0;
}

inline void aci_loop() {
  HCI_Process();
  ble_connection_state = s_bleConnected;
  if (s_bleSetConnectable) {
    setPodDiscoverable();
    s_bleSetConnectable = 0;
  }
}

inline uint8_t lib_aci_send_data(uint8_t ignore, uint8_t* sendBuffer, uint8_t sendLength) {
  (void)ignore;
  if (!s_bleConnected || sendBuffer == NULL || sendLength == 0) {
    return 0;
  }
  // Enforce strict <=20-byte BLE ATT payload limit
  uint8_t safeLen = sendLength > BLE_MAX_PACKET_LEN ? BLE_MAX_PACKET_LEN : sendLength;
  tBleStatus ret = aci_gatt_update_char_value(
    s_uartServHandle,
    s_uartTXCharHandle,
    0,
    safeLen,
    sendBuffer
  );
  return (ret == BLE_STATUS_SUCCESS) ? 1 : 0;
}

#endif // SPATIAL_SPOTTER_BLE_UART_H
